import { EASY_TYPES, type Lap } from "./compliance";
import type { PlannedLite } from "./planned";
import { flattenSteps, QUALITY_TYPES } from "./workout-structure";

// Per-split verdicts for the workout card: was each lap on the planned pace?

export type SplitVerdict = "hit" | "fast" | "slow" | null;

export interface Split {
  durationSec: number;
  distanceM: number;
  /** sec/km, null when the lap has no distance */
  paceSec: number | null;
  avgHr: number | null;
  /** "rest" laps (recoveries, warm-up, cool-down) are drawn but not judged */
  role: "work" | "rest";
  verdict: SplitVerdict;
}

export interface SplitReport {
  splits: Split[];
  /** Planned pace band, sec/km [fast, slow], without tolerance */
  band: [number, number] | null;
  kind: "easy" | "quality" | "other";
  judged: number;
  hits: number;
  fast: number;
  slow: number;
  /** Share of time in HR Z1–Z2, for easy sessions */
  lowHrShare: number | null;
  paceChecked: boolean;
}

/** Same allowance as the compliance score's work band. */
export const TOLERANCE_SEC = 5;
/** Without lap intensity from the watch, laps this much slower than the work band count as recoveries. */
const REST_GAP_SEC = 15;
/** Shorter laps (a stub at the end) give a meaningless pace. */
export const MIN_JUDGED_M = 100;

const WORK_INTENSITY = new Set(["active", "interval"]);
/** Share of time in Z1–Z2 that makes an easy session easy, as in the compliance note. */
const EASY_HR_SHARE = 0.8;

/** Per-km splits stored by ingest (or the card's backfill) in `activities.extra.kmSplits`. */
export function storedKmSplits(extra: Record<string, unknown> | null | undefined): Lap[] | null {
  const v = extra?.kmSplits;
  return Array.isArray(v) && v.length ? (v as Lap[]) : null;
}

/**
 * Kilometre pieces of laps run at a steady pace each (treadmill laps follow the belt speed).
 * A final piece shorter than 50 m is dropped.
 */
export function perKm(laps: Lap[], every = 1000): Lap[] {
  const out: Lap[] = [];
  let d = 0;
  let sec = 0;
  let hrSec = 0;
  let hrSum = 0;
  const close = () => {
    out.push({ durationSec: Math.round(sec), distanceM: Math.round(d), avgHr: hrSec > 0 ? Math.round(hrSum / hrSec) : null });
    d = sec = hrSec = hrSum = 0;
  };
  for (const l of laps) {
    if (l.distanceM <= 0 || l.durationSec <= 0) continue;
    const secPerM = l.durationSec / l.distanceM;
    let left = l.distanceM;
    while (left > 1e-6) {
      const take = Math.min(left, every - d);
      const t = take * secPerM;
      d += take;
      sec += t;
      if (l.avgHr) {
        hrSec += t;
        hrSum += l.avgHr * t;
      }
      left -= take;
      if (d >= every - 1e-6) close();
    }
  }
  if (d >= 50) close();
  return out;
}

/**
 * Consecutive splits joined into groups of the smallest size from `sizes` that leaves at
 * most `maxBars` (ride kilometres into 5 or 10 km pieces). The last group may be shorter.
 */
export function groupSplits(laps: Lap[], maxBars = 25, sizes = [1, 2, 5, 10, 20, 50]): Lap[] {
  const size = sizes.find((n) => Math.ceil(laps.length / n) <= maxBars) ?? sizes[sizes.length - 1];
  if (size <= 1) return laps;
  const out: Lap[] = [];
  for (let i = 0; i < laps.length; i += size) {
    const group = laps.slice(i, i + size);
    const durationSec = group.reduce((s, l) => s + l.durationSec, 0);
    const hrSec = group.reduce((s, l) => s + (l.avgHr ? l.durationSec : 0), 0);
    const hrSum = group.reduce((s, l) => s + (l.avgHr ? l.avgHr * l.durationSec : 0), 0);
    out.push({
      durationSec,
      distanceM: group.reduce((s, l) => s + l.distanceM, 0),
      avgHr: hrSec > 0 ? Math.round(hrSum / hrSec) : null,
    });
  }
  return out;
}

/**
 * Which laps the card draws. Quality sessions keep the watch's laps (one per workout step);
 * everything else gets kilometre splits, the way runners read an easy run. Treadmill splits
 * come from the laps, as only those are rescaled when the belt speeds are entered; while
 * the distance is still the watch's guess the laps are drawn as they are.
 */
export function cardLaps(
  planned: Pick<PlannedLite, "type"> | null,
  a: { laps: Lap[]; treadmill: boolean; paceTrusted: boolean },
  kmSplits: Lap[] | null,
): Lap[] {
  if (planned && QUALITY_TYPES.has(planned.type) && a.laps.length > 1) return a.laps;
  if (a.treadmill) return a.paceTrusted ? perKm(a.laps) : a.laps;
  return kmSplits?.length ? kmSplits : a.laps;
}

function paceBand(planned: PlannedLite, easy: boolean): [number, number] | null {
  const steps = flattenSteps(planned.structure).filter((s) => s.target.type === "pace" && s.target.low && s.target.high);
  const work = steps.filter((s) => s.kind === "work");
  const pick = work.length ? work : easy ? steps.filter((s) => s.kind !== "warmup" && s.kind !== "cooldown") : [];
  if (!pick.length) return null;
  return [Math.min(...pick.map((s) => s.target.low!)), Math.max(...pick.map((s) => s.target.high!))];
}

export function splitVerdicts(
  planned: PlannedLite | null,
  a: { sport: string; laps: Lap[]; hrZoneSeconds?: number[] | null },
  opts: { paceTrusted: boolean },
): SplitReport {
  const kind = planned && EASY_TYPES.has(planned.type) ? "easy" : planned && QUALITY_TYPES.has(planned.type) ? "quality" : "other";
  const band = planned && a.sport === "run" && kind !== "other" ? paceBand(planned, kind === "easy") : null;
  const paceChecked = band !== null && opts.paceTrusted;
  const lo = band ? band[0] - TOLERANCE_SEC : 0;
  const hi = band ? band[1] + TOLERANCE_SEC : 0;
  const hasIntensity = a.laps.some((l) => l.intensity);
  const zones = a.hrZoneSeconds;
  const zoneTotal = zones?.reduce((s, x) => s + x, 0) ?? 0;
  const lowHrShare = kind === "easy" && zones && zoneTotal > 0 ? (zones[0] + zones[1]) / zoneTotal : null;
  // Heart rate governs easy days: a quicker split at an easy heart rate is no miss.
  const easyByHr = lowHrShare !== null && lowHrShare >= EASY_HR_SHARE;

  const splits: Split[] = a.laps.map((l) => {
    const paceSec = l.distanceM > 0 && l.durationSec > 0 ? l.durationSec / (l.distanceM / 1000) : null;
    let role: Split["role"] = "work";
    if (kind === "quality") {
      if (hasIntensity) role = WORK_INTENSITY.has(l.intensity ?? "") ? "work" : "rest";
      // Heuristic for laps recorded before the intensity was kept: jogs and walks well off the work band.
      else if (band) role = paceSec !== null && paceSec <= hi + REST_GAP_SEC ? "work" : "rest";
    }
    let verdict: SplitVerdict = null;
    if (paceChecked && role === "work" && paceSec !== null && l.distanceM >= MIN_JUDGED_M) {
      if (paceSec < lo && !(kind === "easy" && easyByHr)) verdict = "fast";
      // On easy days slower than the band is fine and never a miss.
      else if (paceSec > hi && kind === "quality") verdict = "slow";
      else verdict = "hit";
    }
    return { durationSec: l.durationSec, distanceM: l.distanceM, paceSec, avgHr: l.avgHr ?? null, role, verdict };
  });

  const count = (v: SplitVerdict) => splits.filter((s) => s.verdict === v).length;
  return {
    splits,
    band,
    kind,
    judged: splits.filter((s) => s.verdict !== null).length,
    hits: count("hit"),
    fast: count("fast"),
    slow: count("slow"),
    lowHrShare,
    paceChecked,
  };
}

/** One-line verdict for the card, or null when there is nothing to say. */
export function verdictLine(r: SplitReport, opts: { paceTrusted: boolean }): string | null {
  const hr = r.lowHrShare !== null ? `${Math.round(r.lowHrShare * 100)}% in Z1–2` : null;
  if (r.band && !opts.paceTrusted) return "Treadmill pace not checked";
  if (r.kind === "easy") {
    if (r.lowHrShare !== null && r.lowHrShare >= EASY_HR_SHARE) return `Kept easy · ${hr}`;
    const pace = r.fast > 0 ? `${r.fast} of ${r.judged} splits too fast` : r.judged > 0 && !hr ? "Kept easy" : null;
    return [pace, hr].filter(Boolean).join(" · ") || null;
  }
  if (r.kind === "quality" && r.judged > 0) {
    const unit = r.splits.some((s) => s.role === "rest") ? "reps" : "splits";
    if (r.hits === r.judged) return `On target · all ${r.judged} ${unit}`;
    return `On target · ${r.hits} of ${r.judged} ${unit}`;
  }
  return null;
}
