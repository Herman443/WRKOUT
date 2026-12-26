import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { activities, goals, plans, planWeeks, type PlanWeek } from "@/db/schema";
import { addDays, diffDays, startOfWeek, todayLocal, WEEKDAYS } from "../dates";
import { getProfile, getWeeks, replaceWeekWorkouts } from "../plan-store";
import { checkOutline, checkWeek, needsLongTaper, type GuardrailResult, type RaceInfo } from "../training/guardrails";
import { macroPlanSchema, type MacroPlan, type Phase, type WeekOutline } from "../training/plan";
import { plannedWorkoutInputSchema } from "../training/planned";
import { activityPhrase, OPEN_FIRST_BLOCK_WEEKS, OPEN_NEXT_BLOCK_WEEKS, openPlanNeedsMore } from "../training/sport";
import { AiError, runStructured } from "./client";
import { buildContext } from "./context";

type PlanRow = { plan: typeof plans.$inferSelect; goal: typeof goals.$inferSelect };

const raceInfo = (goal: typeof goals.$inferSelect): RaceInfo => ({
  sport: goal.sport,
  distanceM: goal.distanceM,
  targetTimeSec: goal.targetTimeSec,
});

async function loadPlan(planId: string): Promise<PlanRow> {
  const [row] = await db.select({ plan: plans, goal: goals }).from(plans).innerJoin(goals, eq(plans.goalId, goals.id)).where(eq(plans.id, planId));
  if (!row) throw new Error(`Plan ${planId} not found`);
  return row;
}

/** Asks the coach for an outline and sends it back once when it fails the checks. */
async function draftOutline(task: string, check: (macro: MacroPlan) => GuardrailResult) {
  const context = await buildContext();
  let res = await runStructured({ purpose: "macro_plan", context, task, schema: macroPlanSchema, effort: "high", maxTokens: 64000 });
  let result = check(res.data);
  if (result.errors.length) {
    res = await runStructured({
      purpose: "macro_plan_fix",
      context,
      history: res.history,
      task: `The plan failed these checks:\n- ${result.errors.join("\n- ")}\nReturn the full corrected plan.`,
      schema: macroPlanSchema,
      effort: "high",
      maxTokens: 64000,
    });
    result = check(res.data);
  }
  return { macro: res.data, check: result };
}

const LOAD_CHECKS = `- weekly hours rise by at most about 10 % (after a deload, compared with the last normal week)
- a deload at least every fourth week`;

/** Step 1: phases and an outline for every week up to race day, or the first block of an open-ended plan. */
export async function generateMacroPlan(planId: string): Promise<number[]> {
  const row = await loadPlan(planId);
  const { plan, goal } = row;
  if (!goal.eventDate) return outlineOpenBlock(row, [], OPEN_FIRST_BLOCK_WEEKS);
  const raceWeek = startOfWeek(goal.eventDate);
  const n = diffDays(plan.startDate, raceWeek) / 7 + 1;
  if (n < 1) throw new AiError("The race date is before the plan start");
  const starts = Array.from({ length: n }, (_, i) => addDays(plan.startDate, i * 7));
  const race = raceInfo(goal);

  const task = `Design the macro plan toward ${goal.name}, a ${activityPhrase(goal)} event on ${goal.eventDate}.

The plan has exactly ${n} weeks, indexed 0 to ${n - 1}. Week start dates in order: ${starts.join(", ")}.
The event is in the final week (index ${n - 1}, phase "race"). Today is ${todayLocal()}; week 0 may already be partly over.

Set week 0's volume from the athlete's recent training and their stated weekly workload, not from an ideal. targetHours is the total across all sports.
These checks will be applied:
${LOAD_CHECKS} before the taper
- race week at or below 70 % of peak hours${needsLongTaper(race) ? "; the week before the race at or below 85 % of peak" : ""}
Give each week a one-line focus and its key sessions. Predict a realistic finish time if the plan is followed, or leave it null when the event has no finish time.`;

  const { macro, check } = await draftOutline(task, (m) => checkOutline(m.weeks, race));
  if (macro.weeks.length !== n) throw new AiError(`Expected ${n} weeks, got ${macro.weeks.length}`);

  await db.transaction(async (tx) => {
    await tx.delete(planWeeks).where(eq(planWeeks.planId, planId));
    await tx.insert(planWeeks).values(
      macro.weeks.map((w, i) => ({
        planId,
        index: i,
        startDate: starts[i],
        phase: w.phase,
        isDeload: w.isDeload,
        targetHours: w.targetHours,
        targetRunKm: w.targetRunKm,
        targetBikeHours: w.targetBikeHours,
        focus: w.focus,
        keySessions: w.keySessions,
      })),
    );
    await tx
      .update(plans)
      .set({
        summary: macro.summary,
        macro: { summary: macro.summary, phases: macro.phases },
        predictedFinishSec: macro.predictedFinishSec ? Math.round(macro.predictedFinishSec) : null,
        warnings: [...check.errors, ...check.warnings],
        status: "active",
        error: null,
      })
      .where(eq(plans.id, planId));
  });

  return weeksNeedingDetail(starts);
}

/** Indexes of the weeks that overlap the next 14 days. */
function weeksNeedingDetail(starts: string[]) {
  const today = todayLocal();
  const horizon = addDays(today, 13);
  return starts.flatMap((s, i) => (addDays(s, 6) >= today && s <= horizon ? [i] : []));
}

/**
 * Appends the next block to an open-ended plan once its outline is about to run out (see
 * openPlanNeedsMore). Returns the plan week indexes that need detailed workouts.
 */
export async function extendOpenPlan(planId: string): Promise<number[]> {
  const row = await loadPlan(planId);
  if (row.goal.eventDate || row.plan.status !== "active") return [];
  const weeks = await getWeeks(planId);
  if (!openPlanNeedsMore(weeks.at(-1)?.startDate, todayLocal())) return [];
  return outlineOpenBlock(row, weeks, weeks.length ? OPEN_NEXT_BLOCK_WEEKS : OPEN_FIRST_BLOCK_WEEKS);
}

const toOutline = (w: PlanWeek): WeekOutline => ({
  index: w.index,
  startDate: w.startDate,
  phase: w.phase as Phase,
  isDeload: w.isDeload,
  targetHours: w.targetHours,
  targetRunKm: w.targetRunKm,
  targetBikeHours: w.targetBikeHours,
  focus: w.focus,
  keySessions: w.keySessions,
});

/** Hours actually trained in each of these weeks, by week start. */
async function hoursDone(weeks: PlanWeek[]) {
  const done = new Map<string, number>();
  if (!weeks.length) return done;
  const rows = await db
    .select({ date: activities.localDate, durationSec: activities.durationSec })
    .from(activities)
    .where(and(gte(activities.localDate, weeks[0].startDate), lte(activities.localDate, addDays(weeks.at(-1)!.startDate, 6))));
  for (const r of rows) done.set(startOfWeek(r.date), (done.get(startOfWeek(r.date)) ?? 0) + r.durationSec / 3600);
  return done;
}

/**
 * Outlines `count` weeks of an open-ended plan after the weeks it already has (`before`):
 * the first block when there are none, the next one otherwise. No taper, no race; the ramp
 * and deload rules carry on from the weeks before.
 */
async function outlineOpenBlock({ plan, goal }: PlanRow, before: PlanWeek[], count: number): Promise<number[]> {
  const today = todayLocal();
  const last = before.at(-1);
  const next = last ? addDays(last.startDate, 7) : plan.startDate;
  // A plan left without weeks for a while picks up from this week, not from the past.
  const first = next < startOfWeek(today) ? startOfWeek(today) : next;
  const carried = first === next ? before : [];
  const offset = before.length;
  const starts = Array.from({ length: count }, (_, i) => addDays(first, i * 7));
  const what = activityPhrase(goal);

  let previous = `Set week ${offset}'s volume from the athlete's recent training and their stated weekly workload, not from an ideal.`;
  if (carried.length) {
    const recent = carried.slice(-4);
    const done = await hoursDone(recent);
    previous =
      "The weeks before this block (planned, then trained so far):\n" +
      recent
        .map((w) => {
          const status = w.startDate > today ? "not started" : `${(done.get(w.startDate) ?? 0).toFixed(1)} h done`;
          return `- Week ${w.index} from ${w.startDate}: ${w.phase}${w.isDeload ? ", deload" : ""}, ${w.targetHours} h planned, ${status}. ${w.focus}`;
        })
        .join("\n") +
      "\nCarry on from them, and let the hours actually done decide how much to progress.";
  }

  const task = `${last ? `Continue the athlete's open-ended ${what} training with the next ${count} weeks.` : `Design the first ${count} weeks of open-ended ${what} training.`}
There is no event and no end date: the athlete wants to keep training and see their fitness progress.${goal.notes ? ` What they want from it: ${goal.notes}` : ""} Further blocks are planned as these run out, so make this one a sound step on a longer road, not a peak.

This block has exactly ${count} weeks, indexed ${offset} to ${offset + count - 1}. Week start dates in order: ${starts.join(", ")}. Today is ${today}.
${previous}

targetHours is the total across all sports. Use the phases base, build and recovery (peak only for a short sharpening block when what the athlete wants calls for it); never taper or race. Mark the lighter weeks as deloads. Once volume reaches what the athlete's week allows, progress through quality, specificity and variety rather than more hours.
These checks will be applied:
${LOAD_CHECKS}
Give each week a one-line focus and its key sessions. The summary describes this block: what it builds and why it suits the athlete now. predictedFinishSec is null.`;

  const check = (m: MacroPlan): GuardrailResult => {
    if (m.weeks.length !== count) return { errors: [`The block must have exactly ${count} weeks, not ${m.weeks.length}`], warnings: [] };
    const block = m.weeks.map((w, i) => ({ ...w, index: carried.length + i, startDate: starts[i] }));
    return checkOutline([...carried.map(toOutline), ...block], null, { fromIndex: carried.length });
  };
  const { macro, check: result } = await draftOutline(task, check);
  if (macro.weeks.length !== count) throw new AiError(`Expected ${count} weeks, got ${macro.weeks.length}`);

  await db.transaction(async (tx) => {
    if (!before.length) await tx.delete(planWeeks).where(eq(planWeeks.planId, plan.id));
    await tx.insert(planWeeks).values(
      macro.weeks.map((w, i) => ({
        planId: plan.id,
        index: offset + i,
        startDate: starts[i],
        phase: w.phase,
        isDeload: w.isDeload,
        targetHours: w.targetHours,
        targetRunKm: w.targetRunKm,
        targetBikeHours: w.targetBikeHours,
        focus: w.focus,
        keySessions: w.keySessions,
      })),
    );
    await tx
      .update(plans)
      .set({
        summary: macro.summary,
        macro: { summary: macro.summary, phases: [...(before.length ? (plan.macro?.phases ?? []) : []), ...macro.phases] },
        predictedFinishSec: null,
        warnings: [...(before.length ? plan.warnings : []), ...result.errors, ...result.warnings].slice(-20),
        status: "active",
        error: null,
      })
      .where(eq(plans.id, plan.id));
  });

  return weeksNeedingDetail(starts).map((i) => offset + i);
}

const detailSchema = z.object({
  weeks: z.array(
    z.object({
      weekIndex: z.number().int(),
      workouts: z.array(plannedWorkoutInputSchema),
    }),
  ),
});

/** Step 2: full structured workouts for specific weeks (rolling, about two weeks ahead). */
export async function detailWeeks(planId: string, weekIndexes: number[]) {
  const today = todayLocal();
  const profile = await getProfile();
  const availableDays = profile?.availability?.days ?? [0, 1, 2, 3, 4, 5, 6];
  const weeks = (await getWeeks(planId)).filter((w) => weekIndexes.includes(w.index) && addDays(w.startDate, 6) >= today);
  if (weeks.length === 0) return;

  const task = `Write the detailed workouts for these weeks:
${weeks
  .map(
    (w) =>
      `- Week ${w.index}, ${w.startDate} to ${addDays(w.startDate, 6)}: ${w.phase}${w.isDeload ? " (deload)" : ""}, target ${w.targetHours} h${w.targetRunKm ? `, ${w.targetRunKm} km running` : ""}${w.targetBikeHours ? `, ${w.targetBikeHours} h cycling` : ""}. Focus: ${w.focus}. Key sessions: ${w.keySessions.join("; ") || "your choice"}.`,
  )
  .join("\n")}

Only schedule on or after ${today}, on these days: ${availableDays.map((d) => WEEKDAYS[d]).join(", ")}.
Build on what the athlete actually did recently (see completed activities) and keep sessions they have already done out of the plan.
Every session needs a complete structure with targets from the athlete's paces and zones (heart rate or RPE for activities without pace or power targets).
These checks will be applied per week: at most two sessions a day; at most three quality sessions (two if the week is under 4 h); no hard sessions (quality or long) on consecutive days; the long run at most about 40 % of the week's running time; weekly time close to the target.`;

  const context = await buildContext();
  const run = (history?: Awaited<ReturnType<typeof runStructured>>["history"], fix?: string) =>
    runStructured({
      purpose: fix ? "detail_weeks_fix" : "detail_weeks",
      context,
      history,
      task: fix ?? task,
      schema: detailSchema,
      effort: "high",
      maxTokens: 64000,
    });

  const validate = (data: z.infer<typeof detailSchema>) =>
    weeks.flatMap((w) => {
      const out = data.weeks.find((x) => x.weekIndex === w.index);
      if (!out) return [`Week ${w.index} is missing`];
      return checkWeek(out.workouts.filter((x) => x.date >= today), { availableDays, targetHours: w.targetHours }).errors.map(
        (e) => `Week ${w.index}: ${e}`,
      );
    });

  let res = await run();
  let errors = validate(res.data);
  if (errors.length) {
    res = await run(res.history, `These checks failed:\n- ${errors.join("\n- ")}\nReturn all requested weeks again, corrected.`);
    errors = validate(res.data);
  }

  for (const w of weeks) {
    const out = res.data.weeks.find((x) => x.weekIndex === w.index);
    if (out) await replaceWeekWorkouts(planId, w, out.workouts);
  }
  if (errors.length) {
    const [p] = await db.select({ warnings: plans.warnings }).from(plans).where(eq(plans.id, planId));
    await db
      .update(plans)
      .set({ warnings: [...(p?.warnings ?? []), ...errors].slice(-20) })
      .where(eq(plans.id, planId));
  }
}
