import type { SimpleStep, Sport, Step, Target } from "../training/workout-structure";

// Planned workouts written in Intervals.icu's workout text, which it parses into steps and
// pushes to Garmin Connect (and from there to the watch or bike computer).
// Syntax: https://forum.intervals.icu/t/workout-builder-syntax-quick-guide/123701
//
// Pace and power are written as absolute values. The format has no absolute heart rate, so
// bpm targets become % of the LTHR (or max HR) set in Intervals.icu for that sport, which
// it turns back into the same bpm when it builds the Garmin workout.

/** Heart-rate references from the athlete's Intervals.icu sport settings. */
export interface HrRef {
  lthr: number | null;
  maxHr: number | null;
}

export const INTERVALS_TYPE: Partial<Record<Sport, string>> = { run: "Run", bike: "Ride", swim: "Swim" };

/** Sports that go to the watch: the ones with structured steps Garmin can follow. */
export const syncable = (w: { sport: Sport; structure: Step[] }) => !!INTERVALS_TYPE[w.sport] && w.structure.length > 0;

export function formatDuration(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${h ? `${h}h` : ""}${m ? `${m}m` : ""}${r ? `${r}s` : ""}`;
}

export function formatDistance(m: number): string {
  const metres = Math.max(1, Math.round(m));
  // "m" means minutes in the workout text; metres are "mtr".
  return metres % 100 === 0 && metres >= 1000 ? `${metres / 1000}km` : `${metres}mtr`;
}

function formatPace(secPerKm: number, sport: Sport): string {
  const [unit, sec] = sport === "swim" ? ["/100m", secPerKm / 10] : ["/km", secPerKm];
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}${unit}`;
}

/** Sorted, positive bounds of a target; a single bound stands for both. */
function bounds(t: Target): [number, number] | null {
  const vals = [t.low, t.high].filter((v): v is number => typeof v === "number" && v > 0);
  if (vals.length === 0) return null;
  return [Math.min(...vals), Math.max(...vals)];
}

const range = (lo: string, hi: string) => (lo === hi ? lo : `${lo}-${hi}`);

/** The target part of a step line, or null when it has none Intervals.icu can express. */
export function formatTarget(t: Target, sport: Sport, hr: HrRef): string | null {
  const b = bounds(t);
  if (!b) return null;
  switch (t.type) {
    case "pace": {
      // low is the faster bound (fewer sec/km)
      return `${range(formatPace(b[0], sport), formatPace(b[1], sport))} Pace`;
    }
    case "power":
      return `${range(String(Math.round(b[0])), String(Math.round(b[1])))}w`;
    case "hr": {
      const ref = hr.lthr ?? hr.maxHr;
      if (!ref) return null;
      // Round outwards so the bpm Intervals.icu works back to still cover the planned band.
      const lo = Math.floor((b[0] / ref) * 100);
      const hi = Math.ceil((b[1] / ref) * 100);
      return `${range(String(lo), String(hi))}% ${hr.lthr ? "LTHR" : "HR"}`;
    }
    default:
      return null;
  }
}

// Indoor rides go on to Zwift, which follows power alone (and applies % of FTP to its own
// FTP). Steps planned by effort or heart rate get the matching power band instead.

/** % FTP band for each RPE, roughly Coggan's zones (sweet spot at 6, threshold at 7). */
const RPE_FTP: Record<number, [number, number]> = {
  1: [40, 50],
  2: [45, 55],
  3: [56, 65],
  4: [66, 75],
  5: [76, 87],
  6: [88, 94],
  7: [95, 105],
  8: [106, 120],
  9: [121, 150],
  10: [150, 175],
};

/** Friel's cycling HR zones (% LTHR, upper bounds) to Coggan's power zones (% FTP). */
const HR_TO_FTP: [number, [number, number]][] = [
  [81, [40, 55]],
  [90, [56, 75]],
  [94, [76, 90]],
  [100, [91, 105]],
  [Infinity, [106, 120]],
];

const KIND_FTP: Partial<Record<SimpleStep["kind"], [number, number]>> = {
  warmup: [50, 65],
  cooldown: [45, 60],
  recovery: [40, 55],
  rest: [40, 50],
};

/** A % FTP band for an indoor ride step without a power target, or null to ride it freely. */
export function indoorPowerBand(step: SimpleStep, hr: HrRef): [number, number] | null {
  const t = step.target;
  const b = bounds(t);
  if (t.type === "rpe" && b) {
    const clamp = (v: number) => Math.min(10, Math.max(1, Math.round(v)));
    return [RPE_FTP[clamp(b[0])][0], RPE_FTP[clamp(b[1])][1]];
  }
  if (t.type === "hr" && b && hr.lthr) {
    const pct = ((b[0] + b[1]) / 2 / hr.lthr) * 100;
    return HR_TO_FTP.find(([upper]) => pct < upper)![1];
  }
  return KIND_FTP[step.kind] ?? null;
}

export interface FormatOptions {
  /** Ride on a trainer through Zwift: every step gets a power target where it can */
  indoorRide?: boolean;
}

/**
 * A step's cue, shown on the watch. Anything the parser could read as part of the step
 * (numbers, ramp, freeride, press lap) is dropped, and so is the note with it.
 */
export function cue(step: SimpleStep): string | null {
  const note = step.note?.replace(/\s+/g, " ").trim();
  if (!note || /[\d%^<>=-]|\b(ramp|freeride|press|lap|intensity)\b/i.test(note)) return null;
  if (note.length <= CUE_MAX) return note;
  const cut = note.slice(0, CUE_MAX - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length).replace(/[,.;:]$/, "")}…`;
}

const CUE_MAX = 60;

const INTENSITY: Record<SimpleStep["kind"], string> = {
  warmup: "warmup",
  work: "active",
  recovery: "recovery",
  rest: "rest",
  cooldown: "cooldown",
};

/** Nominal planning length of an open step, which ends on the lap button. */
const OPEN_STEP_SEC = 5 * 60;

export function formatStep(step: SimpleStep, sport: Sport, hr: HrRef, opts: FormatOptions = {}): string {
  const parts: string[] = [];
  const text = cue(step);
  if (text) parts.push(text);
  const d = step.duration;
  if (d.type === "distance" && d.value) parts.push(formatDistance(d.value));
  else if (d.type === "time" && d.value) parts.push(formatDuration(d.value));
  else parts.push(formatDuration(OPEN_STEP_SEC), "press lap");
  if (opts.indoorRide && sport === "bike" && step.target.type !== "power") {
    const band = indoorPowerBand(step, hr);
    // Default for rides: a bare % is of FTP.
    if (band) parts.push(`${band[0]}-${band[1]}%`);
  } else {
    const target = formatTarget(step.target, sport, hr);
    if (target) parts.push(target);
  }
  parts.push(`intensity=${INTENSITY[step.kind]}`);
  return `- ${parts.join(" ")}`;
}

/** The whole structure as workout text. Repeat blocks are set apart by blank lines. */
export function workoutText(steps: Step[], sport: Sport, hr: HrRef, opts: FormatOptions = {}): string {
  const blocks: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) blocks.push(run.join("\n"));
    run = [];
  };
  for (const s of steps) {
    if (s.kind === "repeat") {
      flush();
      if (s.times <= 0 || s.steps.length === 0) continue;
      blocks.push([`${s.times}x`, ...s.steps.map((x) => formatStep(x, sport, hr, opts))].join("\n"));
    } else {
      run.push(formatStep(s, sport, hr, opts));
    }
  }
  flush();
  return blocks.join("\n\n");
}

/** Whether a heart-rate target had to be left off for want of LTHR or max HR. */
export function missingHrRef(steps: Step[], hr: HrRef): boolean {
  if (hr.lthr || hr.maxHr) return false;
  return steps.some((s) => (s.kind === "repeat" ? s.steps : [s]).some((x) => x.target.type === "hr" && bounds(x.target)));
}
