import "server-only";
import { and, eq, gt, gte, lt, lte } from "drizzle-orm";
import { db } from "@/db";
import { activities, plannedWorkouts } from "@/db/schema";
import type { LastWeeklyReview } from "./ai/review";
import { addDays, diffDays, localTime, startOfWeek, todayLocal, weekday } from "./dates";
import { env } from "./env";
import { backfillDailyHealth, fetchDailyHealth, hasOvernightData, logUnsyncedTreadmillSessions, pollGarmin } from "./ingest";
import { syncIntervals } from "./intervals/sync";
import { getKv, setKv } from "./kv";
import { enqueue, hasOpenJob, kickWorker } from "./jobs";
import { getActivePlan, getWeeks, workoutsBetween } from "./plan-store";
import { sendPush } from "./push";
import { isOpenEnded, openPlanNeedsMore } from "./training/sport";
import { formatDuration } from "./training/vdot";

/** Everything the 15-minute scheduler does. Each step is independent and failure-tolerant. */
export async function tick(now = new Date()) {
  const today = todayLocal(now);
  const { hour } = localTime(now);
  const log: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      log[name] = (await fn()) ?? "ok";
    } catch (e) {
      console.error(`tick step ${name} failed`, e);
      log[name] = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
  };

  if (env.garminApiKey && hour >= 5) await step("garmin", async () => (await pollGarmin()).length);
  await step("treadmill", () => logUnsyncedTreadmillSessions(now));

  // The watch often syncs last night's sleep and HRV well after 07:00, and until then Garmin
  // answers with empty fields. Keep asking every tick until they arrive (or give up at
  // 15:00), then fill in any earlier mornings that were stored empty.
  if (env.garminApiKey && hour >= 7 && (await getKv<string>("health_date")) !== today) {
    await step("health", async () => {
      const row = await fetchDailyHealth(today);
      if (!hasOvernightData(row) && hour < 15) return "waiting for sync";
      await setKv("health_date", today);
      return { today: hasOvernightData(row), backfilled: await backfillDailyHealth(today) };
    });
  }

  const active = await getActivePlan();

  if (active && hour === 19 && (await getKv<string>("evening_push_date")) !== today) {
    await step("evening", async () => {
      await setKv("evening_push_date", today);
      const tomorrow = addDays(today, 1);
      const tomorrows = (await workoutsBetween(active.plan.id, tomorrow, tomorrow)).filter((w) => w.status === "planned");
      if (tomorrows.length === 0) return sendPush({ title: "Rest day", body: "Nothing planned tomorrow. Recover well.", url: "/", tag: "tomorrow" });
      const main = tomorrows[0];
      const more = tomorrows.length > 1 ? ` (+${tomorrows.length - 1} more)` : "";
      return sendPush({
        title: `Tomorrow: ${main.title}`,
        body: `${main.plannedDurationSec ? formatDuration(main.plannedDurationSec) : ""}${more}. ${main.purpose}`.trim(),
        url: `/workout/${main.id}`,
        tag: "tomorrow",
      });
    });
  }

  if (active && hour >= 5) {
    await step("missed", async () => {
      const overdue = await db
        .select()
        .from(plannedWorkouts)
        .where(
          and(
            eq(plannedWorkouts.planId, active.plan.id),
            eq(plannedWorkouts.status, "planned"),
            lt(plannedWorkouts.date, today),
            gte(plannedWorkouts.date, addDays(today, -14)),
          ),
        );
      if (overdue.length === 0) return 0;
      for (const w of overdue) await db.update(plannedWorkouts).set({ status: "missed" }).where(eq(plannedWorkouts.id, w.id));
      const recent = overdue.filter((w) => diffDays(w.date, today) <= 2);
      if (recent.length) {
        const list = recent.map((w) => `${w.date}: ${w.title}${w.key ? " (key session)" : ""}`).join("; ");
        await enqueue("coach_note", { trigger: "missed", text: `These planned sessions were not completed: ${list}.` });
      }
      return overdue.length;
    });
  }

  // Sunday's review waits for the day's planned sessions to be done (from 18:00), or runs at
  // 21:00 regardless, so a late workout is not left out of the summary.
  if (active && weekday(today) === 6 && hour >= 18 && (await getKv<string>("weekly_review_week")) !== startOfWeek(today)) {
    await step("weekly_review", async () => {
      if (hour < 21) {
        const left = (await workoutsBetween(active.plan.id, today, today)).filter((w) => w.status === "planned");
        if (left.length) return `waiting for ${left.map((w) => w.title).join(", ")}`;
      }
      await setKv("weekly_review_week", startOfWeek(today));
      await enqueue("weekly_review", { planId: active.plan.id, week: startOfWeek(today) });
    });
  }

  // An activity from the reviewed week that arrives after the review (a late session, or a
  // watch that syncs overnight) gets the review redone, until the end of the following Monday.
  if (active) {
    await step("weekly_review_redo", async () => {
      const last = await getKv<LastWeeklyReview>("weekly_review_last");
      if (!last || today > addDays(last.week, 7)) return null;
      const late = await db
        .select({ createdAt: activities.createdAt, analysisStatus: activities.analysisStatus })
        .from(activities)
        .where(
          and(
            gte(activities.localDate, last.week),
            lte(activities.localDate, addDays(last.week, 6)),
            gt(activities.createdAt, new Date(last.startedAt)),
          ),
        );
      // Remember the newest activity a redo was queued for, so a failing redo is not retried forever.
      const newest = late.reduce((max, a) => Math.max(max, a.createdAt.getTime()), 0);
      if (late.length === 0 || newest <= ((await getKv<number>("weekly_review_redo_for")) ?? 0)) return null;
      if (await hasOpenJob("weekly_review")) return null;
      // Let the new activity's own analysis finish first so the review can draw on it.
      if (late.some((a) => a.analysisStatus === "pending" || a.analysisStatus === "running") && (await hasOpenJob("analyze_activity"))) {
        return "waiting for activity analysis";
      }
      await setKv("weekly_review_redo_for", newest);
      await enqueue("weekly_review", { planId: active.plan.id, week: last.week });
      return `redo for ${late.length} late activit${late.length === 1 ? "y" : "ies"}`;
    });
  }

  // An open-ended plan gets its next block of weeks before the outline runs out. One try a
  // day per block, so a failing extension doesn't call the coach every 15 minutes.
  if (active?.plan.status === "active" && isOpenEnded(active.goal)) {
    await step("extend", async () => {
      const last = (await getWeeks(active.plan.id)).at(-1)?.startDate ?? null;
      if (!openPlanNeedsMore(last, today)) return null;
      const tried = await getKv<{ after: string | null; date: string }>("open_plan_extend");
      if (tried && tried.after === last && tried.date === today) return "tried today";
      if ((await hasOpenJob("extend_plan")) || (await hasOpenJob("macro_plan"))) return "queued";
      await setKv("open_plan_extend", { after: last, date: today });
      await enqueue("extend_plan", { planId: active.plan.id });
      return `extending after ${last}`;
    });
  }

  if (active?.plan.status === "active") {
    await step("detail", async () => {
      const horizon = addDays(today, 9);
      const missing = (await getWeeks(active.plan.id))
        .filter((w) => w.detailStatus === "outline" && w.startDate <= horizon && addDays(w.startDate, 6) >= today)
        .map((w) => w.index);
      if (missing.length && !(await hasOpenJob("detail_weeks")) && !(await hasOpenJob("weekly_review"))) {
        await enqueue("detail_weeks", { planId: active.plan.id, weekIndexes: missing });
      }
      return missing;
    });
  }

  const keyExpires = process.env.GARMIN_API_KEY_EXPIRES;
  if (keyExpires && diffDays(today, keyExpires) <= 14 && (await getKv<string>("garmin_key_warned")) !== keyExpires) {
    await step("garmin_key", async () => {
      await setKv("garmin_key_warned", keyExpires);
      await sendPush({
        title: "Garmin key expires soon",
        body: `Your Garmin Personal API key expires on ${keyExpires}. Create a new one in Garmin Connect and update GARMIN_API_KEY.`,
        url: "/settings",
        tag: "garmin-key",
      });
    });
  }

  // Keeps the coming two weeks on the Intervals.icu calendar, and so on the watch.
  if (env.intervalsApiKey) {
    await step("intervals", async () => {
      const s = await syncIntervals(now);
      return s ? { sent: s.sent, created: s.created, updated: s.updated, deleted: s.deleted } : "already running";
    });
  }

  await kickWorker();
  return log;
}
