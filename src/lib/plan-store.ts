import "server-only";
import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  analyses,
  athleteProfile,
  coachMessages,
  goals,
  planChanges,
  plannedWorkouts,
  plans,
  planWeeks,
  type PlannedWorkout,
  type PlanWeek,
} from "@/db/schema";
import { deriveMarkers, type Markers } from "./athlete";
import { addDays, startOfWeek, todayLocal } from "./dates";
import { activeSec } from "./training/active-time";
import { EASY_PACE_WINDOW_DAYS, learnEasyPace } from "./training/easy-pace";
import { applyOps, changesOverlap, classifyChanges, mergeChanges, type ChangeOp, type ChangeSet } from "./training/changes";
import { checkWeek } from "./training/guardrails";
import { estimateWorkoutLoad } from "./training/load";
import type { PlannedLite, PlannedWorkoutInput } from "./training/planned";
import { paceTrusted } from "./training/treadmill";
import { flattenSteps, stepPace, structureTotals, type WorkoutType } from "./training/workout-structure";

export async function getProfile() {
  const [p] = await db.select().from(athleteProfile).where(eq(athleteProfile.id, 1));
  return p ?? null;
}

/** Markers with the easy band learned from recent Z2 running when there is enough of it. */
export async function getMarkers(profile?: Awaited<ReturnType<typeof getProfile>>): Promise<Markers> {
  const p = profile === undefined ? await getProfile() : profile;
  const z2 = deriveMarkers(p).zones.runHr?.[1];
  if (!z2) return deriveMarkers(p);
  const rows = await db
    .select({
      laps: activities.laps,
      subSport: activities.subSport,
      extra: activities.extra,
      durationSec: activities.durationSec,
      movingSec: activities.movingSec,
      distanceM: activities.distanceM,
      avgHr: activities.avgHr,
    })
    .from(activities)
    .where(and(eq(activities.sport, "run"), gte(activities.localDate, addDays(todayLocal(), -EASY_PACE_WINDOW_DAYS))));
  const runs = rows.filter(paceTrusted).map((r) => ({ laps: r.laps, activeSec: activeSec(r), distanceM: r.distanceM, avgHr: r.avgHr }));
  return deriveMarkers(p, learnEasyPace(runs, z2));
}

export async function getActivePlan() {
  const [row] = await db
    .select({ goal: goals, plan: plans })
    .from(plans)
    .innerJoin(goals, eq(plans.goalId, goals.id))
    .where(inArray(plans.status, ["active", "generating"]))
    .orderBy(desc(plans.createdAt))
    .limit(1);
  return row ?? null;
}

export async function getWeeks(planId: string) {
  return db.select().from(planWeeks).where(eq(planWeeks.planId, planId)).orderBy(asc(planWeeks.index));
}

export async function workoutsBetween(planId: string, from: string, to: string) {
  return db
    .select()
    .from(plannedWorkouts)
    .where(and(eq(plannedWorkouts.planId, planId), gte(plannedWorkouts.date, from), lte(plannedWorkouts.date, to)))
    .orderBy(asc(plannedWorkouts.date), asc(plannedWorkouts.createdAt));
}

export const toLite = (w: PlannedWorkout): PlannedLite => ({
  id: w.id,
  date: w.date,
  sport: w.sport,
  type: w.type as WorkoutType,
  title: w.title,
  key: w.key,
  plannedDurationSec: w.plannedDurationSec,
  plannedDistanceM: w.plannedDistanceM,
  structure: w.structure,
  status: w.status,
});

const liteToInput = (w: PlannedLite): PlannedWorkoutInput => ({ ...w, purpose: "", description: "" });

/** Normalises an AI-written workout into a row, filling totals and planned load. */
function toRow(planId: string, weekId: string | null, w: PlannedWorkoutInput, easyPace: number) {
  const totals = structureTotals(w.structure, easyPace);
  const durationSec = w.plannedDurationSec ?? (totals.durationSec || null);
  const flat = flattenSteps(w.structure).map((s) => ({
    kind: s.kind,
    zone: s.target.zone,
    durationSec:
      s.duration.type === "time"
        ? (s.duration.value ?? 0)
        : s.duration.type === "distance"
          ? ((s.duration.value ?? 0) / 1000) * stepPace(s, easyPace)
          : 0,
  }));
  return {
    planId,
    weekId,
    date: w.date,
    sport: w.sport,
    type: w.type,
    title: w.title,
    purpose: w.purpose,
    description: w.description,
    key: w.key,
    plannedDurationSec: durationSec ? Math.round(durationSec) : null,
    plannedDistanceM: w.plannedDistanceM ?? (w.sport === "run" && totals.distanceM ? totals.distanceM : null),
    plannedLoad: estimateWorkoutLoad(flat, w.type, durationSec),
    structure: w.structure,
    source: "ai" as const,
  };
}

async function easyPace() {
  const m = await getMarkers();
  return m.zones.runPaces ? (m.zones.runPaces.easy[0] + m.zones.runPaces.easy[1]) / 2 : 360;
}

async function weekIdFor(planId: string, date: string) {
  const [w] = await db
    .select({ id: planWeeks.id })
    .from(planWeeks)
    .where(and(eq(planWeeks.planId, planId), eq(planWeeks.startDate, startOfWeek(date))));
  return w?.id ?? null;
}

/** Replaces the not-yet-done AI workouts of a week with a freshly detailed set. */
export async function replaceWeekWorkouts(planId: string, week: PlanWeek, inputs: PlannedWorkoutInput[]) {
  const today = todayLocal();
  const end = addDays(week.startDate, 6);
  const pace = await easyPace();
  const rows = inputs
    .filter((w) => w.date >= today && w.date >= week.startDate && w.date <= end)
    .map((w) => toRow(planId, week.id, w, pace));
  await db.transaction(async (tx) => {
    await tx
      .delete(plannedWorkouts)
      .where(
        and(
          eq(plannedWorkouts.weekId, week.id),
          eq(plannedWorkouts.status, "planned"),
          eq(plannedWorkouts.source, "ai"),
          gte(plannedWorkouts.date, today),
        ),
      );
    if (rows.length) await tx.insert(plannedWorkouts).values(rows);
    await tx.update(planWeeks).set({ detailStatus: "detailed" }).where(eq(planWeeks.id, week.id));
  });
}

export async function applyChangeOps(planId: string, ops: ChangeOp[]) {
  const pace = await easyPace();
  // Resolve week ids up front: queries inside the transaction must use `tx`, and a
  // second pooled query while the transaction holds a connection can deadlock.
  const dates = ops.flatMap((op) => (op.op === "move" ? [op.newDate] : op.op === "modify" || op.op === "add" ? [op.workout.date] : []));
  const weekIds = new Map<string, string | null>();
  for (const date of dates) {
    const key = startOfWeek(date);
    if (!weekIds.has(key)) weekIds.set(key, await weekIdFor(planId, date));
  }
  const weekFor = async (date: string) => weekIds.get(startOfWeek(date)) ?? null;
  await db.transaction(async (tx) => {
    for (const op of ops) {
      switch (op.op) {
        case "remove":
          await tx.delete(plannedWorkouts).where(and(eq(plannedWorkouts.id, op.workoutId), eq(plannedWorkouts.planId, planId)));
          break;
        case "move":
          await tx
            .update(plannedWorkouts)
            .set({ date: op.newDate, weekId: await weekFor(op.newDate), status: "planned" })
            .where(and(eq(plannedWorkouts.id, op.workoutId), eq(plannedWorkouts.planId, planId)));
          break;
        case "modify": {
          const row = toRow(planId, await weekFor(op.workout.date), op.workout, pace);
          await tx
            .update(plannedWorkouts)
            .set({ ...row, status: "planned" })
            .where(and(eq(plannedWorkouts.id, op.workoutId), eq(plannedWorkouts.planId, planId)));
          break;
        }
        case "add":
          await tx.insert(plannedWorkouts).values(toRow(planId, await weekFor(op.workout.date), op.workout, pace));
          break;
      }
    }
  });
}

/**
 * Stores a coach change set as a pending proposal; nothing changes until the athlete
 * approves it (decideChange). A proposal still waiting that touches the same workouts or
 * days is updated instead of adding another: the new ops win where they overlap, and any
 * further waiting proposals that then overlap are folded in too.
 */
export async function proposeChange(
  planId: string,
  trigger: "activity" | "weekly_review" | "coach_note" | "missed",
  changeSet: ChangeSet,
) {
  if (changeSet.ops.length === 0) return null;
  const today = todayLocal();
  const current = (await workoutsBetween(planId, addDays(today, -7), addDays(today, 120))).map(toLite);

  const pending = await db
    .select()
    .from(planChanges)
    .where(and(eq(planChanges.planId, planId), eq(planChanges.status, "pending")))
    .orderBy(asc(planChanges.createdAt));
  const absorbed: typeof pending = [];
  let ops = changeSet.ops;
  const rationales = [changeSet.rationale];
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of pending) {
      if (absorbed.includes(p) || !changesOverlap(p.ops, ops, current)) continue;
      const merged = mergeChanges(p.ops, ops, current, today);
      if (merged.keptOlder) rationales.unshift(p.rationale);
      ops = merged.ops;
      absorbed.push(p);
      grew = true;
    }
  }

  const { scope, reasons } = await assessChange(ops, current, today);
  const values = { trigger, scope, rationale: [...new Set(rationales)].join("\n\n"), reasons, ops };
  if (absorbed.length === 0) {
    const [change] = await db.insert(planChanges).values({ planId, status: "pending", ...values }).returning();
    return change;
  }

  // Keep the oldest proposal's id (analyses and coach messages link to it) and fold the rest into it.
  const [target, ...rest] = absorbed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return db.transaction(async (tx) => {
    const [change] = await tx
      .update(planChanges)
      .set({ ...values, createdAt: new Date() })
      .where(eq(planChanges.id, target.id))
      .returning();
    if (rest.length) {
      const ids = rest.map((r) => r.id);
      await tx.update(analyses).set({ changeId: target.id }).where(inArray(analyses.changeId, ids));
      await tx.update(coachMessages).set({ changeId: target.id }).where(inArray(coachMessages.changeId, ids));
      await tx.delete(planChanges).where(inArray(planChanges.id, ids));
    }
    return change;
  });
}

/**
 * Applies a change the athlete asked for and the coach agreed to, without waiting for
 * approval. Waiting proposals lose the ops that touch the same workouts or days (the
 * athlete's request wins), and one left with nothing is dropped, so nothing else is
 * applied along with it.
 */
export async function applyRequestedChange(
  planId: string,
  trigger: "coach_note",
  changeSet: ChangeSet,
) {
  if (changeSet.ops.length === 0) return null;
  const today = todayLocal();
  const window = () => workoutsBetween(planId, addDays(today, -7), addDays(today, 120)).then((rows) => rows.map(toLite));
  const before = await window();

  const { scope, reasons } = await assessChange(changeSet.ops, before, today);
  const [created] = await db
    .insert(planChanges)
    .values({ planId, trigger, scope, status: "pending", rationale: changeSet.rationale, reasons, ops: changeSet.ops })
    .returning();
  await decideChange(created.id, true);
  const [change] = await db.select().from(planChanges).where(eq(planChanges.id, created.id));
  if (change.status !== "applied") return change;

  const pending = await db
    .select()
    .from(planChanges)
    .where(and(eq(planChanges.planId, planId), eq(planChanges.status, "pending")));
  const after = await window();
  for (const p of pending) {
    if (!changesOverlap(p.ops, changeSet.ops, before)) continue;
    const merged = mergeChanges(p.ops, changeSet.ops, before, today);
    const kept = merged.ops.slice(0, merged.keptOlder);
    if (kept.length === 0) {
      await db.update(planChanges).set({ status: "rejected", decidedAt: new Date() }).where(eq(planChanges.id, p.id));
    } else {
      await db.update(planChanges).set({ ops: kept, ...(await assessChange(kept, after, today)) }).where(eq(planChanges.id, p.id));
    }
  }
  return change;
}

/** Size of a change set, plus the week guardrails it would break. */
async function assessChange(ops: ChangeOp[], current: PlannedLite[], today: string) {
  const { scope: baseScope, reasons } = classifyChanges(ops, current, today);
  let scope = baseScope;

  const profile = await getProfile();
  const after = applyOps(current, ops);
  const touched = new Set(
    ops.flatMap((op) => [
      ...("workoutId" in op ? [current.find((w) => w.id === op.workoutId)?.date] : []),
      op.op === "move" ? op.newDate : undefined,
      op.op === "modify" || op.op === "add" ? op.workout.date : undefined,
    ]),
  );
  const weeks = new Set([...touched].filter((d): d is string => !!d).map(startOfWeek));
  for (const week of weeks) {
    const inWeek = after.filter((w) => startOfWeek(w.date) === week && w.status !== "skipped" && w.date >= today);
    const { errors } = checkWeek(inWeek.map(liteToInput), {
      availableDays: profile?.availability?.days ?? [0, 1, 2, 3, 4, 5, 6],
      targetHours: null,
    });
    if (errors.length) {
      scope = "major";
      reasons.push(...errors.map((e) => `Check: ${e}`));
    }
  }
  return { scope, reasons };
}

export async function decideChange(id: string, approve: boolean) {
  const [change] = await db.select().from(planChanges).where(eq(planChanges.id, id));
  if (!change || change.status !== "pending") return;
  if (!approve) {
    await db.update(planChanges).set({ status: "rejected", decidedAt: new Date() }).where(eq(planChanges.id, id));
    return;
  }
  try {
    await applyChangeOps(change.planId, change.ops);
    await db.update(planChanges).set({ status: "applied", decidedAt: new Date() }).where(eq(planChanges.id, id));
  } catch (e) {
    await db
      .update(planChanges)
      .set({ status: "failed", error: e instanceof Error ? e.message : String(e), decidedAt: new Date() })
      .where(eq(planChanges.id, id));
  }
}
