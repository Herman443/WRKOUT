import "server-only";
import { asc, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { activities, coachMessages, dailyHealth, planChanges } from "@/db/schema";
import { addDays, diffDays, formatDay, startOfWeek, toLocalDate, todayLocal, weekday, WEEKDAYS } from "../dates";
import { getActivePlan, getMarkers, getProfile, getWeeks, workoutsBetween } from "../plan-store";
import { getKv } from "../kv";
import { acwr, fitnessSeries } from "../training/load";
import { activeSec } from "../training/active-time";
import { activityName, activityPhrase, speedFor } from "../training/sport";
import { isTreadmill, paceTrusted, type RunSurface } from "../training/treadmill";
import { formatDuration, formatPace } from "../training/vdot";
import type { Zone } from "../training/zones";

const km = (m: number | null | undefined) => (m ? `${(m / 1000).toFixed(1)} km` : "");
const zoneLine = (zones: Zone[] | null, unit: (n: number) => string) =>
  zones?.map((z) => `${z.name} ${unit(z.low)}–${unit(z.high)}`).join(", ") ?? "unknown";

export async function fitnessToday() {
  const today = todayLocal();
  const from = addDays(today, -120);
  const rows = await db
    .select({ date: activities.localDate, load: activities.load })
    .from(activities)
    .where(gte(activities.localDate, from));
  const loads = rows.map((r) => ({ date: r.date, load: r.load ?? 0 }));
  const series = fitnessSeries(loads, from, today);
  const last = series.at(-1)!;
  return { ctl: last.ctl, atl: last.atl, tsb: last.tsb, acwr: acwr(loads, today), series };
}

/** Plain-text snapshot of everything the coach needs to know right now. */
export async function buildContext(
  opts: {
    upcomingDays?: number;
    /** Days of coach chat to include; older messages are left out so passing remarks don't linger. */
    conversationDays?: number;
  } = {},
): Promise<string> {
  const today = todayLocal();
  const profile = await getProfile();
  const m = await getMarkers(profile);
  const active = await getActivePlan();
  const out: string[] = [];

  out.push(`Today is ${formatDay(today, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} (${today}).`);

  out.push("\n## Athlete");
  if (profile) {
    const age = profile.birthYear ? new Date().getFullYear() - profile.birthYear : null;
    out.push(
      [profile.name, profile.sex, age && `${age} y`, profile.weightKg && `${profile.weightKg} kg`, `${profile.experience} level`]
        .filter(Boolean)
        .join(", "),
    );
    if (profile.prs.length)
      out.push(`Results: ${profile.prs.map((r) => `${r.label} ${formatDuration(r.timeSec)}${r.date ? ` (${r.date})` : ""}`).join("; ")}`);
    out.push(
      `Markers: VDOT ${m.vdot ? m.vdot.toFixed(1) : "unknown"}${m.vdotSource ? ` (from ${m.vdotSource})` : ""}, max HR ${profile.maxHr ?? "?"}, resting HR ${profile.restingHr ?? "?"}, run LTHR ${profile.lthrRun ?? "?"}, bike LTHR ${profile.lthrBike ?? "?"}, FTP ${profile.ftp ? `${profile.ftp} W` : "?"}, zone 2 pace ${profile.zone2PaceSecPerKm ? `${formatPace(profile.zone2PaceSecPerKm)}/km` : "?"}`,
    );
    const p = m.zones.runPaces;
    if (p)
      out.push(
        `Run paces (sec/km): Recovery ${Math.round(p.recovery[0])}–${Math.round(p.recovery[1])} (${formatPace(p.recovery[0])}–${formatPace(p.recovery[1])}/km), Easy ${Math.round(p.easy[0])}–${Math.round(p.easy[1])} (${formatPace(p.easy[0])}–${formatPace(p.easy[1])}/km)${
          m.learnedEasyPace
            ? ` (fast end learned from ${m.learnedEasyPace.runs} recent easy runs at Z2 heart rate; it updates itself, so don't propose zone 2 pace changes)`
            : m.easyPaceSource === "zone 2 pace"
              ? " (fast end is the athlete's own zone 2 pace)"
              : ""
        }, Marathon ${Math.round(p.marathon)} (${formatPace(p.marathon)}), Threshold ${Math.round(p.threshold)} (${formatPace(p.threshold)}), Interval ${Math.round(p.interval)} (${formatPace(p.interval)}), Repetition ${Math.round(p.repetition)} (${formatPace(p.repetition)})`,
      );
    out.push(`Run HR zones: ${zoneLine(m.zones.runHr, (n) => `${n}`)}`);
    const z2 = m.zones.runHr?.[1];
    if (z2) out.push(`Easy-day heart-rate cap: ${z2.high} bpm (top of run Z2).`);
    out.push(`Bike HR zones: ${zoneLine(m.zones.bikeHr, (n) => `${n}`)}`);
    if (m.zones.bikePower) out.push(`Power zones (W): ${zoneLine(m.zones.bikePower, (n) => `${n}`)}`);
    const a = profile.availability;
    if (a)
      out.push(
        `Availability: ${a.days.map((d) => WEEKDAYS[d]).join(", ")}; long day ${WEEKDAYS[a.longDay]}; about ${a.weeklyHours} h/week` +
          (a.weeklyRunKm ? `, ~${a.weeklyRunKm} km running` : "") +
          (a.weeklyBikeHours ? `, ~${a.weeklyBikeHours} h cycling` : "") +
          (a.maxWeekdayMinutes ? `; weekday sessions up to ${a.maxWeekdayMinutes} min` : "") +
          `; strength ${a.strength ? "wanted" : "not wanted"}`,
      );
    if ((await getKv<RunSurface>("run_surface")) === "treadmill")
      out.push(
        "Runs mostly on a treadmill: the app shows pace targets as belt speed. Prefer steps with steady, time- or distance-based targets that are easy to set on a belt, and write hill work as incline (%).",
      );
    if (profile.notes) out.push(`Athlete notes: ${profile.notes}`);
  } else {
    out.push("No profile yet.");
  }

  if (active) {
    const { goal, plan } = active;
    out.push("\n## Goal");
    const what = activityName(goal);
    if (goal.eventDate) {
      out.push(
        `${goal.name}: ${what}${goal.distanceM ? `, ${km(goal.distanceM)}` : ""} on ${goal.eventDate} (${Math.ceil(diffDays(today, goal.eventDate) / 7)} weeks away)` +
          (goal.targetTimeSec ? `, target ${formatDuration(goal.targetTimeSec)}` : ""),
      );
      if (goal.notes) out.push(`Goal notes: ${goal.notes}`);
    } else {
      const week = Math.floor(diffDays(plan.startDate, today) / 7) + 1;
      out.push(
        `Open-ended ${activityPhrase(goal)} training: no event and no end date. Started ${plan.startDate}` +
          (week >= 1 ? ` (now in week ${week})` : "") +
          ". It continues in blocks of a few weeks; the aim is steady, sustainable progress the athlete can see.",
      );
      if (goal.notes) out.push(`What the athlete wants from it: ${goal.notes}`);
    }

    const weeks = await getWeeks(plan.id);
    if (weeks.length) {
      out.push("\n## Plan");
      if (plan.summary) out.push(plan.summary);
      const current = weeks.find((w) => w.startDate === startOfWeek(today));
      const upcoming = weeks.filter((w) => w.startDate >= startOfWeek(addDays(today, -7))).slice(0, 6);
      for (const w of upcoming) {
        out.push(
          `- Week ${w.index} from ${w.startDate}${w === current ? " (this week)" : ""}: ${w.phase}${w.isDeload ? ", deload" : ""}, ${w.targetHours} h` +
            (w.targetRunKm ? `, ${w.targetRunKm} km run` : "") +
            `. ${w.focus}`,
        );
      }
    }

    const horizon = addDays(today, opts.upcomingDays ?? 14);
    const workouts = await workoutsBetween(plan.id, addDays(today, -14), horizon);
    if (workouts.length) {
      out.push("\n## Planned workouts (past 14 days and upcoming), with ids");
      for (const w of workouts) {
        out.push(
          `- [${w.id}] ${w.date} ${WEEKDAYS[weekday(w.date)]} ${w.sport}/${w.type}${w.key ? " KEY" : ""}: "${w.title}", ` +
            `${w.plannedDurationSec ? formatDuration(w.plannedDurationSec) : "?"}${w.plannedDistanceM ? `, ${km(w.plannedDistanceM)}` : ""} — ${w.status}`,
        );
      }
    }
  }

  const recent = await db
    .select()
    .from(activities)
    .where(gte(activities.localDate, addDays(today, -28)))
    .orderBy(asc(activities.startTime));
  if (recent.length) {
    out.push("\n## Completed activities (last 28 days)");
    for (const a of recent) {
      const belt = isTreadmill(a.subSport) ? (paceTrusted(a) ? " (treadmill)" : " (treadmill, distance is the watch's guess)") : "";
      // The watch's own activity type says what an "other" session actually was (skiing, rowing, yoga…).
      const kind = a.sport === "other" && a.subSport ? ` (${a.subSport})` : "";
      const speed = a.sport === "run" && !paceTrusted(a) ? null : speedFor(a.sport, activeSec(a), a.distanceM);
      out.push(
        `- ${a.localDate} ${a.sport}${kind}${belt} "${a.name}": ${formatDuration(activeSec(a))}${a.distanceM ? `, ${km(a.distanceM)}` : ""}` +
          (speed ? `, ${speed.value}${speed.unit === "km/h" ? " km/h" : speed.unit}` : "") +
          (a.avgHr ? `, avg HR ${a.avgHr}` : "") +
          (a.normalizedPowerW ? `, NP ${a.normalizedPowerW} W` : "") +
          (a.load ? `, load ${Math.round(a.load)}` : "") +
          (a.compliance ? `, plan match ${a.compliance.score}` : "") +
          (a.rpe ? `, RPE ${a.rpe}` : "") +
          (a.notes ? `, note: ${a.notes}` : ""),
      );
    }
  }

  const f = await fitnessToday();
  out.push("\n## Fitness and readiness");
  out.push(`Fitness (CTL) ${f.ctl}, fatigue (ATL) ${f.atl}, form (TSB) ${f.tsb}, acute:chronic ratio ${f.acwr ?? "n/a"}`);
  const health = await db
    .select()
    .from(dailyHealth)
    .where(gte(dailyHealth.date, addDays(today, -7)))
    .orderBy(asc(dailyHealth.date));
  for (const h of health) {
    out.push(
      `- ${h.date}: ` +
        [
          h.sleepSec && `sleep ${formatDuration(h.sleepSec).replace(/:\d\d$/, "")} h`,
          h.sleepScore && `sleep score ${h.sleepScore}`,
          h.hrvMs && `HRV ${Math.round(h.hrvMs)} ms${h.hrvStatus ? ` (${h.hrvStatus.toLowerCase()})` : ""}`,
          h.restingHr && `resting HR ${h.restingHr}`,
          h.bodyBattery && `body battery ${h.bodyBattery}`,
          h.stress && `stress ${h.stress}`,
        ]
          .filter(Boolean)
          .join(", "),
    );
  }

  const since = addDays(today, -(opts.conversationDays ?? 3));
  const messages = (await db.select().from(coachMessages).orderBy(desc(coachMessages.createdAt)).limit(8))
    .map((msg) => ({ ...msg, date: toLocalDate(msg.createdAt) }))
    .filter((msg) => msg.date >= since);
  if (messages.length) {
    out.push("\n## Recent conversation (dated; what was said applies to when it was said)");
    for (const msg of messages.reverse()) {
      const ago = diffDays(msg.date, today);
      const when = `${formatDay(msg.date)}, ${ago === 0 ? "today" : ago === 1 ? "yesterday" : `${ago} days ago`}`;
      out.push(`${msg.role === "user" ? "Athlete" : "Coach"} (${when}): ${msg.content}`);
    }
  }

  const pending = await db.select().from(planChanges).where(eq(planChanges.status, "pending"));
  if (pending.length) {
    out.push("\n## Pending proposals awaiting the athlete");
    for (const p of pending) out.push(`- ${p.rationale}`);
  }

  return out.join("\n");
}
