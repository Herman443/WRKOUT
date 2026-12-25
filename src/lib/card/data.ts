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
import { cardLaps, groupSplits, splitVerdicts, storedKmSplits, verdictLine } from "@/lib/training/splits";
import { isTreadmill, paceTrusted } from "@/lib/training/treadmill";
import type { WorkoutType } from "@/lib/training/workout-structure";
import { cardMetric } from "./metric";
import type { CardData } from "./render";

/** What a session is called after its sport, for "Easy run" → "Easy ride". */
const SPORT_NOUN: Record<string, string> = { run: "run", bike: "ride", swim: "swim", strength: "strength session", other: "session" };
/** Garmin activity types seen under "other". */
const OTHER_NOUN: Record<string, string> = { walking: "walk", hiking: "hike", casual_walking: "walk", speed_walking: "walk" };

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

  const metric = cardMetric(a.sport, a.distanceM);
  const treadmill = a.sport === "run" && isTreadmill(a.subSport);
  const trusted = paceTrusted(a);
  // Runs and rides are read by the kilometre (rides grouped into longer pieces); swims and
  // sessions without a distance by their laps.
  const byKm = !treadmill && (a.sport === "run" || a.sport === "bike") && metric !== "hr";
  const stored = byKm ? (storedKmSplits(a.extra) ?? (await backfillKmSplits(a, persist))) : null;
  const km = stored && a.sport === "bike" ? groupSplits(stored) : stored;
  const laps = cardLaps(planned, { laps: a.laps, treadmill, paceTrusted: trusted }, km);
  const report = splitVerdicts(planned, { sport: a.sport, laps, hrZoneSeconds: a.hrZoneSeconds }, { paceTrusted: trusted });

  const runSec = activeSec(a);
  const distKm = a.distanceM ? a.distanceM / 1000 : null;
  // "other" says what it was from Garmin's type: "walking" → "walk".
  const otherType = a.sport === "other" && a.subSport ? (OTHER_NOUN[a.subSport] ?? a.subSport.replace(/_/g, " ")) : null;
  const noun = otherType || (SPORT_NOUN[a.sport] ?? a.sport);
  const typeLabel = planned
    ? (TYPE_LABEL[planned.type] ?? planned.type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))
    : null;
  const subtitle = typeLabel
    ? a.sport === "run"
      ? typeLabel
      : typeLabel.replace(/ run\b/, ` ${noun}`)
    : distKm
      ? `${distKm.toFixed(1)} km ${noun}`
      : noun.replace(/^./, (c) => c.toUpperCase());

  return {
    activity: a,
    data: {
      title: planned?.title ?? a.name,
      subtitle,
      date: formatDay(a.localDate, { weekday: "short", day: "numeric", month: "short" }),
      level: planned ? typeLevel(planned.type) : 2,
      distanceM: trusted ? a.distanceM : null,
      activeSec: runSec,
      paceSec: trusted && distKm && metric !== "hr" ? runSec / distKm : null,
      avgHr: a.avgHr,
      powerW: a.sport === "bike" ? (a.avgPowerW ?? null) : null,
      metric,
      report,
      verdict: verdictLine(report, { paceTrusted: trusted }),
    },
  };
}
