import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { activities, plannedWorkouts, type Activity } from "@/db/schema";
import { formatDay } from "@/lib/dates";
import { garmin } from "@/lib/garmin/client";
import { toLite } from "@/lib/plan-store";
import { activeSec } from "@/lib/training/active-time";
import type { Lap } from "@/lib/training/compliance";
import { typeLevel } from "@/lib/training/intensity";
import { cardLaps, splitVerdicts, storedKmSplits, verdictLine } from "@/lib/training/splits";
import { isTreadmill, paceTrusted } from "@/lib/training/treadmill";
import type { WorkoutType } from "@/lib/training/workout-structure";
import type { CardData } from "./render";

const TYPE_LABEL: Partial<Record<WorkoutType, string>> = {
  easy: "Easy run",
  recovery: "Recovery run",
  long: "Long run",
  endurance: "Endurance run",
  strides: "Easy run with strides",
  progression: "Progression run",
  fartlek: "Fartlek",
  tempo: "Tempo run",
  threshold: "Threshold",
  intervals: "Intervals",
  vo2max: "VO2max intervals",
  hills: "Hill repeats",
  sweet_spot: "Sweet spot",
  race_pace: "Race pace",
  race: "Race",
};

/**
 * Kilometre splits for an activity ingested before they were kept: parsed from the Garmin
 * file once, then cached on the activity. Null when there is no file to read.
 */
async function backfillKmSplits(a: Activity, persist: boolean): Promise<Lap[] | null> {
  if (!a.garminId) return null;
  try {
    const { parseFit } = await import("@/lib/garmin/fit");
    const { kmSplits } = parseFit(await garmin.downloadActivity(a.garminId));
    if (!kmSplits.length) return null;
    if (persist) await db.update(activities).set({ extra: { ...a.extra, kmSplits } }).where(eq(activities.id, a.id));
    return kmSplits;
  } catch (e) {
    console.warn(`Km splits backfill failed for ${a.id}`, e);
    return null;
  }
}

/** `persist: false` reads without caching the backfilled splits (previews against real data). */
export async function loadCardData(id: string, { persist = true } = {}): Promise<{ data: CardData; activity: Activity } | null> {
  const [a] = await db.select().from(activities).where(eq(activities.id, id));
  if (!a) return null;
  const [row] = a.plannedWorkoutId
    ? await db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, a.plannedWorkoutId))
    : [];
  const planned = row ? toLite(row) : null;

  const treadmill = isTreadmill(a.subSport);
  const trusted = paceTrusted(a);
  const km = (!treadmill && a.sport === "run" && (storedKmSplits(a.extra) ?? (await backfillKmSplits(a, persist)))) || null;
  const laps = cardLaps(planned, { laps: a.laps, treadmill, paceTrusted: trusted }, km);
  const report = splitVerdicts(planned, { sport: a.sport, laps, hrZoneSeconds: a.hrZoneSeconds }, { paceTrusted: trusted });

  const runSec = activeSec(a);
  const distKm = a.distanceM ? a.distanceM / 1000 : null;
  const subtitle = planned
    ? (TYPE_LABEL[planned.type] ?? planned.type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))
    : distKm
      ? `${distKm.toFixed(1)} km ${a.sport === "run" ? "run" : a.sport}`
      : a.sport;

  return {
    activity: a,
    data: {
      title: planned?.title ?? a.name,
      subtitle,
      date: formatDay(a.localDate, { weekday: "short", day: "numeric", month: "short" }),
      level: planned ? typeLevel(planned.type) : 2,
      distanceM: trusted ? a.distanceM : null,
      activeSec: runSec,
      paceSec: trusted && distKm && a.sport === "run" ? runSec / distKm : null,
      avgHr: a.avgHr,
      report,
      verdict: verdictLine(report, { paceTrusted: trusted }),
    },
  };
}
