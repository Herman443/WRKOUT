import { describe, expect, it } from "vitest";
import { canDrawCard, cardMetric, formatMetric, splitValue } from "./metric";
import { groupSplits } from "../training/splits";

describe("card metric", () => {
  it("picks the measure by sport", () => {
    expect(cardMetric("run", 10000)).toBe("pace");
    expect(cardMetric("bike", 40000)).toBe("speed");
    expect(cardMetric("swim", 2000)).toBe("swim");
    expect(cardMetric("strength", null)).toBe("hr");
    expect(cardMetric("bike", 0)).toBe("hr");
  });

  it("formats a split in the sport's unit", () => {
    const s = { paceSec: 120, avgHr: 150 };
    expect(formatMetric("pace", s)).toBe("2:00");
    expect(formatMetric("speed", s)).toBe("30.0");
    expect(formatMetric("swim", s)).toBe("0:12");
    expect(formatMetric("hr", s)).toBe("150");
    expect(splitValue("hr", s)).toBe(150);
    expect(splitValue("speed", s)).toBeCloseTo(1000 / 120);
  });

  it("draws cards for rides, swims and sessions with heart rate", () => {
    expect(canDrawCard({ sport: "bike", distanceM: 25000, avgHr: null, laps: [] })).toBe(true);
    expect(canDrawCard({ sport: "swim", distanceM: 400, avgHr: null, laps: [] })).toBe(true);
    expect(canDrawCard({ sport: "run", distanceM: 500, avgHr: 140, laps: [] })).toBe(false);
    expect(canDrawCard({ sport: "strength", distanceM: null, avgHr: 120, laps: [] })).toBe(true);
    expect(canDrawCard({ sport: "other", distanceM: null, avgHr: null, laps: [{}] })).toBe(false);
  });
});

describe("group splits", () => {
  const km = (n: number) => Array.from({ length: n }, () => ({ durationSec: 120, distanceM: 1000, avgHr: 140 }));

  it("keeps short rides by the kilometre", () => {
    expect(groupSplits(km(20))).toHaveLength(20);
  });

  it("joins long rides into 5 or 10 km pieces", () => {
    const g = groupSplits(km(62));
    expect(g).toHaveLength(13);
    expect(g[0]).toEqual({ durationSec: 600, distanceM: 5000, avgHr: 140 });
    expect(g[12].distanceM).toBe(2000);
    expect(groupSplits(km(180))).toHaveLength(18);
  });
});
