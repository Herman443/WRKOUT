import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { addDays, todayLocal } from "../dates";
import { env } from "../env";
import { getKv, setKv } from "../kv";
import { getActivePlan, workoutsBetween } from "../plan-store";
import type { PlannedWorkout } from "@/db/schema";
import type { RideSurface } from "../training/sport";
import { intervals, type IntervalsWorkoutEvent } from "./client";
import { INTERVALS_TYPE, missingHrRef, syncable, workoutText, type HrRef } from "./format";

// Mirrors the coming two weeks of planned workouts onto the Intervals.icu calendar, which
// pushes them to Garmin Connect and on to the watch. One-way: a workout changed here is
// rewritten there, one removed or skipped here is deleted there, and events not created
// by WRKOUT are never touched.

export const SYNC_DAYS = 14;
const EXTERNAL_PREFIX = "wrkout-";
const STATE_KEY = "intervals_sync";
const LOCK_KEY = "intervals_sync_lock";
const LOCK_MS = 2 * 60 * 1000;

interface SyncState {
  /** planned workout id → the event it was sent as, and a hash of what was sent */
  events: Record<string, { eventId: number; hash: string }>;
}

export interface SyncStatus {
  at: number;
  sent: number;
  created: number;
  updated: number;
  deleted: number;
  /** Sports whose heart-rate targets were left off: no LTHR or max HR in Intervals.icu */
  missingHr: string[];
  error: string | null;
}

/**
 * The event for a planned workout. An indoor ride is a "VirtualRide", which Intervals.icu can
 * send to Zwift alone (its Zwift upload limited to that type), with power on every step.
 */
export function eventFor(w: PlannedWorkout, hr: HrRef, ride: RideSurface = "outdoor"): IntervalsWorkoutEvent {
  const indoorRide = w.sport === "bike" && ride === "indoor";
  return {
    category: "WORKOUT",
    start_date_local: `${w.date}T00:00:00`,
    type: indoorRide ? "VirtualRide" : INTERVALS_TYPE[w.sport]!,
    name: w.title,
    description: workoutText(w.structure, w.sport, hr, { indoorRide }),
    ...(indoorRide ? { indoor: true } : {}),
    ...(w.plannedDurationSec ? { moving_time: w.plannedDurationSec } : {}),
    external_id: `${EXTERNAL_PREFIX}${w.id}`,
  };
}

const hashOf = (e: IntervalsWorkoutEvent) => createHash("sha256").update(JSON.stringify(e)).digest("hex").slice(0, 16);

/** A short lease in kv so a tick and a job never sync at once (and create an event twice). */
async function withLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const token = randomUUID();
  const now = Date.now();
  const value = JSON.stringify({ token, until: now + LOCK_MS });
  const got = await db.execute(sql`
    insert into wrkout.kv (key, value) values (${LOCK_KEY}, ${value}::jsonb)
    on conflict (key) do update set value = excluded.value
    where (wrkout.kv.value->>'until')::bigint < ${now}
    returning key`);
  if (got.length === 0) return null;
  try {
    return await fn();
  } finally {
    await db.execute(sql`delete from wrkout.kv where key = ${LOCK_KEY} and value->>'token' = ${token}`);
  }
}

/** Runs one sync and records how it went. Returns null when not set up or already running. */
export async function syncIntervals(now = new Date()): Promise<SyncStatus | null> {
  if (!env.intervalsApiKey) return null;
  return withLock(async () => {
    try {
      const status = await reconcile(now);
      await setKv("intervals_status", status);
      return status;
    } catch (e) {
      const previous = await getKv<SyncStatus>("intervals_status");
      const failed: SyncStatus = {
        ...(previous ?? { sent: 0, created: 0, updated: 0, deleted: 0, missingHr: [] }),
        at: Date.now(),
        error: e instanceof Error ? e.message : String(e),
      };
      await setKv("intervals_status", failed);
      throw e;
    }
  });
}

/** For callers that should not fail because Intervals.icu did (jobs, server actions). */
export async function syncIntervalsQuietly() {
  if (!env.intervalsApiKey) return;
  await syncIntervals().catch((e) => console.warn("Intervals.icu sync failed", e));
}

async function reconcile(now: Date): Promise<SyncStatus> {
  const today = todayLocal(now);
  const end = addDays(today, SYNC_DAYS - 1);
  const active = await getActivePlan();
  const wanted = active
    ? (await workoutsBetween(active.plan.id, today, end)).filter(
        (w) => (w.status === "planned" || w.status === "completed") && syncable(w),
      )
    : [];

  const hrRefs = new Map<string, HrRef>();
  for (const type of new Set(wanted.map((w) => INTERVALS_TYPE[w.sport]!))) {
    const s = await intervals.sportSettings(type);
    hrRefs.set(type, { lthr: s?.lthr || null, maxHr: s?.max_hr || null });
  }

  const ride = (await getKv<RideSurface>("ride_surface")) ?? "outdoor";
  const state = (await getKv<SyncState>(STATE_KEY)) ?? { events: {} };
  const remote = (await intervals.listWorkouts(today, end)) ?? [];
  const knownIds = new Set(Object.values(state.events).map((e) => e.eventId));
  const ours = remote.filter((e) => e.external_id?.startsWith(EXTERNAL_PREFIX) || knownIds.has(e.id));

  const next: SyncState = { events: {} };
  const kept = new Set<number>();
  let created = 0;
  let updated = 0;
  const missingHr = new Set<string>();

  for (const w of wanted) {
    const type = INTERVALS_TYPE[w.sport]!;
    const hr = hrRefs.get(type)!;
    if (missingHrRef(w.structure, hr)) missingHr.add(type);
    const event = eventFor(w, hr, ride);
    const hash = hashOf(event);
    const prev = state.events[w.id];
    const existing = ours.find((e) => e.external_id === event.external_id || e.id === prev?.eventId);
    if (!existing) {
      const made = await intervals.create(event);
      next.events[w.id] = { eventId: made.id, hash };
      kept.add(made.id);
      created++;
    } else {
      if (prev?.hash !== hash) {
        await intervals.update(existing.id, event);
        updated++;
      }
      next.events[w.id] = { eventId: existing.id, hash };
      kept.add(existing.id);
    }
    // Save as we go, so an error halfway does not lose track of events already created.
    await setKv(STATE_KEY, { events: { ...state.events, ...next.events } });
  }

  let deleted = 0;
  for (const e of ours) {
    if (kept.has(e.id)) continue;
    await intervals.remove(e.id);
    deleted++;
  }
  await setKv(STATE_KEY, next);

  return { at: Date.now(), sent: wanted.length, created, updated, deleted, missingHr: [...missingHr], error: null };
}
