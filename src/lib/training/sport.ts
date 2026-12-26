import { addDays } from "../dates";
import { formatPace } from "./vdot";
import type { Sport } from "./workout-structure";

// What a plan trains for, and how each sport is talked about and measured. Running and
// cycling get their own paces, power and zones; any other activity the athlete names is
// planned as sport "other", with heart rate and effort as its targets.

export type GoalSport = "run" | "bike" | "swim" | "triathlon" | "other";

/** Where the athlete rides; "indoor" sends rides to Zwift with power targets. Stored in kv `ride_surface`. */
export type RideSurface = "outdoor" | "indoor";

/** The activities the goal form offers; "other" comes with the athlete's own name for it. */
export const GOAL_SPORTS = ["run", "bike", "other"] as const;
export type GoalSportChoice = (typeof GOAL_SPORTS)[number];

export interface GoalLike {
  sport: GoalSport;
  activity?: string | null;
  eventDate?: string | null;
}

/** The goal form's choice for a goal's sport (swimming and triathlon are typed in under "other"). */
export const sportChoice = (sport: GoalSport): GoalSportChoice => (sport === "run" || sport === "bike" ? sport : "other");

/** Reads the goal form's activity choice. */
export const parseSportChoice = (v: unknown): GoalSportChoice =>
  (GOAL_SPORTS as readonly string[]).includes(String(v)) ? (String(v) as GoalSportChoice) : "run";

const ACTIVITY_NAME: Record<Exclude<GoalSport, "other">, string> = {
  run: "Running",
  bike: "Cycling",
  swim: "Swimming",
  triathlon: "Triathlon",
};

/** What the plan trains, e.g. "Running", or the athlete's own words for an "other" activity. */
export function activityName(goal: GoalLike): string {
  if (goal.sport === "other") return goal.activity?.trim() || "Training";
  return ACTIVITY_NAME[goal.sport];
}

/** Lower-cased for use mid-sentence, keeping the athlete's own capitals ("Padel", "CrossFit"). */
export function activityPhrase(goal: GoalLike): string {
  const name = activityName(goal);
  return goal.sport === "other" ? name : name.toLowerCase();
}

/** True when the plan has no event: it keeps rolling and tracks progress instead of counting down. */
export const isOpenEnded = (goal: GoalLike) => !goal.eventDate;

/** The workout sport that fulfils a goal's own sessions (triathlon has several, so none). */
export function goalSessionSport(goal: GoalLike): Sport | null {
  return goal.sport === "triathlon" ? null : goal.sport;
}

const SESSION_LABEL: Record<Sport, string> = { run: "Run", bike: "Ride", swim: "Swim", strength: "Strength", other: "Session" };

/** A planned session's sport as a label; "other" sessions of an "other" plan use the athlete's name for it. */
export function sessionLabel(sport: Sport, goal?: GoalLike | null): string {
  if (sport === "other" && goal?.sport === "other" && goal.activity?.trim()) return goal.activity.trim();
  return SESSION_LABEL[sport] ?? "Session";
}

const PLURAL: Partial<Record<Sport, string>> = { run: "runs", bike: "rides", swim: "swims" };

/** "runs", "rides", "swims", or "sessions" for anything else. */
export const sessionsWord = (sport: Sport) => PLURAL[sport] ?? "sessions";

/**
 * How fast an activity went, the way its sport is usually read: pace per km for running,
 * pace per 100 m for swimming, speed for everything else.
 */
export function speedFor(sport: string, durationSec: number, distanceM: number | null | undefined) {
  if (!distanceM || distanceM <= 0 || durationSec <= 0) return null;
  if (sport === "run") return { value: formatPace(durationSec / (distanceM / 1000)), unit: "/km", label: "Pace" };
  if (sport === "swim") return { value: formatPace(durationSec / (distanceM / 100)), unit: "/100m", label: "Pace" };
  return { value: (distanceM / 1000 / (durationSec / 3600)).toFixed(1), unit: "km/h", label: "Speed" };
}

// Open-ended plans are outlined a block at a time and extended before they run out.

/** Weeks in the first outline of an open-ended plan: two three-plus-one cycles. */
export const OPEN_FIRST_BLOCK_WEEKS = 8;
/** Weeks added each time an open-ended plan is extended. */
export const OPEN_NEXT_BLOCK_WEEKS = 4;
/** Extend once the outline ends less than this many days from today. */
export const OPEN_LOOKAHEAD_DAYS = 21;

/** Whether an open-ended plan whose last outlined week starts on `lastWeekStart` needs its next block. */
export function openPlanNeedsMore(lastWeekStart: string | null | undefined, today: string): boolean {
  if (!lastWeekStart) return true;
  return addDays(lastWeekStart, 6) < addDays(today, OPEN_LOOKAHEAD_DAYS);
}
