import { formatPace } from "@/lib/training/vdot";

// What the workout card's bars measure, by sport: runs by pace, rides by speed, swims by
// pace per 100 m, and sessions without a distance (strength, other) by heart rate.

export type CardMetric = "pace" | "speed" | "swim" | "hr";

export function cardMetric(sport: string, distanceM: number | null | undefined): CardMetric {
  if (!distanceM || distanceM <= 0) return "hr";
  if (sport === "bike") return "speed";
  if (sport === "swim") return "swim";
  return "pace";
}

/** Whether an activity has enough to draw a card from. */
export function canDrawCard(a: {
  sport: string;
  distanceM: number | null;
  avgHr: number | null;
  laps: { avgHr?: number | null }[];
}): boolean {
  const metric = cardMetric(a.sport, a.distanceM);
  if (metric === "hr") return a.avgHr != null || a.laps.some((l) => l.avgHr);
  return (a.distanceM ?? 0) >= (metric === "swim" ? 100 : 1000);
}

export const METRIC_UNIT: Record<CardMetric, string> = { pace: "/km", speed: "km/h", swim: "/100m", hr: "bpm" };
export const METRIC_NAME: Record<CardMetric, string> = { pace: "Pace", speed: "Speed", swim: "Pace", hr: "Heart rate" };

/** Bar height basis: bigger is a harder split (speed, or heart rate). */
export function splitValue(metric: CardMetric, s: { paceSec: number | null; avgHr: number | null }): number | null {
  if (metric === "hr") return s.avgHr || null;
  return s.paceSec ? 1000 / s.paceSec : null;
}

/** A split's value as printed on the card, without the unit. */
export function formatMetric(metric: CardMetric, s: { paceSec: number | null; avgHr: number | null }): string | null {
  if (metric === "hr") return s.avgHr ? String(Math.round(s.avgHr)) : null;
  if (!s.paceSec) return null;
  if (metric === "speed") return (3600 / s.paceSec).toFixed(1);
  if (metric === "swim") return formatPace(s.paceSec / 10);
  return formatPace(s.paceSec);
}
