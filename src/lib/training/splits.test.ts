import { describe, expect, it } from "vitest";
import type { Lap } from "./compliance";
import type { PlannedLite } from "./planned";
import { distanceSplits } from "../garmin/fit";
import { cardLaps, perKm, splitVerdicts, verdictLine } from "./splits";
import type { Step } from "./workout-structure";

const none = { type: "none" as const, zone: null, low: null, high: null };

function plan(type: PlannedLite["type"], structure: Step[]): PlannedLite {
  return {
    id: "p",
    date: "2026-11-22",
    sport: "run",
    type,
    title: "Test",
    key: false,
    plannedDurationSec: null,
    plannedDistanceM: null,
    structure,
    status: "completed",
  };
}

const km = (paceSec: number, extra: Partial<Lap> = {}): Lap => ({ durationSec: paceSec, distanceM: 1000, ...extra });

const easy = plan("easy", [
  { kind: "work", duration: { type: "time", value: 2400 }, target: { type: "pace", zone: "Easy", low: 335, high: 370 }, note: null },
]);

const intervals = plan("intervals", [
  { kind: "warmup", duration: { type: "time", value: 600 }, target: none, note: null },
  {
    kind: "repeat",
    times: 3,
    steps: [
      { kind: "work", duration: { type: "distance", value: 1000 }, target: { type: "pace", zone: "Interval", low: 240, high: 248 }, note: null },
      { kind: "recovery", duration: { type: "time", value: 120 }, target: none, note: null },
    ],
  },
]);

describe("split verdicts", () => {
  it("flags only too-fast splits on an easy run", () => {
    const r = splitVerdicts(easy, { sport: "run", laps: [km(340), km(390), km(320), { durationSec: 20, distanceM: 60 }] }, { paceTrusted: true });
    expect(r.band).toEqual([335, 370]);
    expect(r.splits.map((s) => s.verdict)).toEqual(["hit", "hit", "fast", null]);
    expect(r).toMatchObject({ kind: "easy", judged: 3, hits: 2, fast: 1, slow: 0 });
    expect(verdictLine(r, { paceTrusted: true })).toBe("1 of 3 splits too fast");
  });

  it("lets an easy heart rate overrule a quick split", () => {
    const r = splitVerdicts(easy, { sport: "run", laps: [km(320), km(360)], hrZoneSeconds: [300, 1500, 200, 0, 0] }, { paceTrusted: true });
    expect(r.splits.map((s) => s.verdict)).toEqual(["hit", "hit"]);
    expect(verdictLine(r, { paceTrusted: true })).toBe("Kept easy · 90% in Z1–2");
  });

  it("flags quick splits when the heart rate wasn't easy either", () => {
    const hot = [200, 600, 1000, 200, 0];
    const quick = splitVerdicts(easy, { sport: "run", laps: [km(320), km(360)], hrZoneSeconds: hot }, { paceTrusted: true });
    expect(verdictLine(quick, { paceTrusted: true })).toBe("1 of 2 splits too fast · 40% in Z1–2");
    const slow = splitVerdicts(easy, { sport: "run", laps: [km(450), km(450)], hrZoneSeconds: hot }, { paceTrusted: true });
    expect(verdictLine(slow, { paceTrusted: true })).toBe("40% in Z1–2");
  });

  it("uses the watch's lap intensity to find the reps", () => {
    const laps = [
      km(330, { intensity: "warmup" }),
      km(244, { intensity: "active" }),
      { durationSec: 120, distanceM: 300, intensity: "rest" },
      km(238, { intensity: "active" }),
      { durationSec: 120, distanceM: 300, intensity: "rest" },
      km(260, { intensity: "active" }),
    ];
    const r = splitVerdicts(intervals, { sport: "run", laps }, { paceTrusted: true });
    expect(r.splits.map((s) => s.role)).toEqual(["rest", "work", "rest", "work", "rest", "work"]);
    expect(r.splits.map((s) => s.verdict)).toEqual([null, "hit", null, "hit", null, "slow"]);
    expect(verdictLine(r, { paceTrusted: true })).toBe("On target · 2 of 3 reps");
  });

  it("guesses reps from pace on laps without intensity", () => {
    const laps = [km(330), km(230), { durationSec: 120, distanceM: 300 }, km(246), { durationSec: 120, distanceM: 300 }, km(250)];
    const r = splitVerdicts(intervals, { sport: "run", laps }, { paceTrusted: true });
    expect(r.splits.map((s) => s.role)).toEqual(["rest", "work", "rest", "work", "rest", "work"]);
    expect(r.splits.map((s) => s.verdict)).toEqual([null, "fast", null, "hit", null, "hit"]);
  });

  it("judges nothing on an uncorrected treadmill run", () => {
    const r = splitVerdicts(easy, { sport: "run", laps: [km(300), km(340)] }, { paceTrusted: false });
    expect(r.judged).toBe(0);
    expect(verdictLine(r, { paceTrusted: false })).toBe("Treadmill pace not checked");
  });

  it("only draws the splits without a plan", () => {
    const r = splitVerdicts(null, { sport: "run", laps: [km(300), km(340)] }, { paceTrusted: true });
    expect(r).toMatchObject({ kind: "other", band: null, judged: 0 });
    expect(r.splits.every((s) => s.role === "work" && s.verdict === null)).toBe(true);
    expect(verdictLine(r, { paceTrusted: true })).toBeNull();
  });
});

describe("card laps", () => {
  const steps = [km(330), km(240)];
  const kms = [km(300), km(301), km(302)];
  it("uses km splits for easy and unplanned runs", () => {
    expect(cardLaps(easy, { laps: steps, treadmill: false, paceTrusted: true }, kms)).toBe(kms);
    expect(cardLaps(null, { laps: steps, treadmill: false, paceTrusted: true }, kms)).toBe(kms);
  });
  it("keeps step laps for quality sessions and guessed treadmill runs", () => {
    expect(cardLaps(intervals, { laps: steps, treadmill: false, paceTrusted: true }, kms)).toBe(steps);
    expect(cardLaps(easy, { laps: steps, treadmill: true, paceTrusted: false }, kms)).toBe(steps);
    expect(cardLaps(easy, { laps: steps, treadmill: false, paceTrusted: true }, null)).toBe(steps);
  });
  it("cuts corrected treadmill laps into kilometres", () => {
    const belt = [{ durationSec: 900, distanceM: 2000, avgHr: 130 }, { durationSec: 300, distanceM: 670, avgHr: 140 }];
    expect(cardLaps(easy, { laps: belt, treadmill: true, paceTrusted: true }, null)).toEqual(perKm(belt));
    expect(perKm(belt)).toEqual([
      { durationSec: 450, distanceM: 1000, avgHr: 130 },
      { durationSec: 450, distanceM: 1000, avgHr: 130 },
      { durationSec: 300, distanceM: 670, avgHr: 140 },
    ]);
    expect(perKm([{ durationSec: 610, distanceM: 2030 }]).map((l) => l.distanceM)).toEqual([1000, 1000]);
  });
});

describe("distance splits", () => {
  // 3.4 km at a steady 5:00/km, one record every 5 s, with a 2-minute pause after 2 km.
  const points: { t: number; d: number; hr: number | null }[] = [];
  let t = 0;
  for (let d = 0; d <= 3400; d += 1000 / 60) {
    points.push({ t, d, hr: 150 });
    t += 5000;
    if (Math.abs(d - 2000) < 1000 / 120) t += 120_000;
  }
  const splits = distanceSplits(points);
  it("cuts a split every kilometre and keeps the remainder", () => {
    expect(splits.map((s) => s.distanceM)).toEqual([1000, 1000, 1000, 400]);
    expect(splits.slice(0, 3).map((s) => s.durationSec)).toEqual([300, 300, 300]);
    expect(splits[3].durationSec).toBe(120);
    expect(splits[0].avgHr).toBe(150);
  });
  it("drops a stub under 50 m", () => {
    expect(distanceSplits(points.filter((p) => p.d <= 1030)).map((s) => s.distanceM)).toEqual([1000]);
  });
});
