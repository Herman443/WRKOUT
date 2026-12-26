import { describe, expect, it } from "vitest";
import type { SimpleStep, Step } from "../training/workout-structure";
import { cue, formatDistance, formatDuration, formatTarget, missingHrRef, syncable, workoutText } from "./format";

const none = { type: "none" as const, zone: null, low: null, high: null };
const hr = { lthr: 170, maxHr: 190 };
const noHr = { lthr: null, maxHr: null };

const step = (over: Partial<SimpleStep>): SimpleStep => ({
  kind: "work",
  duration: { type: "time", value: 600 },
  target: none,
  note: null,
  ...over,
});

describe("intervals.icu workout text", () => {
  it("formats durations and distances", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(90)).toBe("1m30s");
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(5430)).toBe("1h30m30s");
    // "m" is minutes in the format, so metres need "mtr"
    expect(formatDistance(400)).toBe("400mtr");
    expect(formatDistance(1000)).toBe("1km");
    expect(formatDistance(1200)).toBe("1.2km");
    expect(formatDistance(1609)).toBe("1609mtr");
  });

  it("writes pace and power as absolute values", () => {
    expect(formatTarget({ type: "pace", zone: "T", low: 250, high: 260 }, "run", hr)).toBe("4:10/km-4:20/km Pace");
    expect(formatTarget({ type: "pace", zone: null, low: 245, high: null }, "run", hr)).toBe("4:05/km Pace");
    expect(formatTarget({ type: "pace", zone: null, low: 1000, high: 1100 }, "swim", hr)).toBe("1:40/100m-1:50/100m Pace");
    expect(formatTarget({ type: "power", zone: null, low: 210.4, high: 240 }, "bike", hr)).toBe("210-240w");
  });

  it("turns bpm into % LTHR, rounded outwards, falling back to max HR", () => {
    expect(formatTarget({ type: "hr", zone: "Z2", low: 140, high: 150 }, "run", hr)).toBe("82-89% LTHR");
    expect(formatTarget({ type: "hr", zone: "Z2", low: 140, high: 150 }, "run", { lthr: null, maxHr: 200 })).toBe("70-75% HR");
    expect(formatTarget({ type: "hr", zone: "Z2", low: 140, high: 150 }, "run", noHr)).toBeNull();
  });

  it("leaves out targets it cannot express", () => {
    expect(formatTarget({ type: "rpe", zone: null, low: 6, high: 7 }, "run", hr)).toBeNull();
    expect(formatTarget(none, "run", hr)).toBeNull();
  });

  it("keeps only notes the parser cannot misread", () => {
    expect(cue(step({ note: "Relaxed, conversational" }))).toBe("Relaxed, conversational");
    expect(cue(step({ note: "Hold 4:15/km" }))).toBeNull();
    expect(cue(step({ note: "ramp up gradually" }))).toBeNull();
    expect(cue(step({ note: "Last one 5x faster" }))).toBeNull();
    expect(cue(step({ note: "Conversational throughout. Ease off on gradients rather than pushing over them." }))).toBe(
      "Conversational throughout. Ease off on gradients rather…",
    );
  });

  it("writes a full workout with a repeat block", () => {
    const steps: Step[] = [
      step({ kind: "warmup", duration: { type: "time", value: 900 }, target: { type: "hr", zone: "Z1", low: 120, high: 140 }, note: "Easy" }),
      {
        kind: "repeat",
        times: 5,
        steps: [
          step({ duration: { type: "distance", value: 1000 }, target: { type: "pace", zone: "I", low: 225, high: 230 } }),
          step({ kind: "recovery", duration: { type: "time", value: 120 } }),
        ],
      },
      step({ kind: "cooldown", duration: { type: "open", value: null } }),
    ];
    expect(workoutText(steps, "run", hr)).toBe(
      [
        "- Easy 15m 70-83% LTHR intensity=warmup",
        "",
        "5x",
        "- 1km 3:45/km-3:50/km Pace intensity=active",
        "- 2m intensity=recovery",
        "",
        "- 5m press lap intensity=cooldown",
      ].join("\n"),
    );
  });

  it("gives every indoor ride step a power target for Zwift", () => {
    const steps: Step[] = [
      step({ kind: "warmup", duration: { type: "time", value: 600 } }),
      {
        kind: "repeat",
        times: 3,
        steps: [
          step({ target: { type: "rpe", zone: null, low: 6, high: 7 } }),
          step({ kind: "recovery", duration: { type: "time", value: 180 }, target: { type: "rpe", zone: null, low: 2, high: 2 } }),
        ],
      },
      step({ target: { type: "hr", zone: "Z2", low: 140, high: 150 } }),
      step({ target: { type: "power", zone: null, low: 200, high: 220 } }),
      step({ target: { type: "rpe", zone: null, low: null, high: null } }),
    ];
    expect(workoutText(steps, "bike", hr, { indoorRide: true })).toBe(
      [
        "- 10m 50-65% intensity=warmup",
        "",
        "3x",
        "- 10m 88-105% intensity=active",
        "- 3m 45-55% intensity=recovery",
        "",
        // 145 bpm is 85 % of LTHR 170: Friel Z2, so Coggan Z2 power
        "- 10m 56-75% intensity=active",
        "- 10m 200-220w intensity=active",
        "- 10m intensity=active",
      ].join("\n"),
    );
    // Outdoors the same ride keeps its own targets
    expect(workoutText(steps, "bike", hr).split("\n")[3]).toBe("- 10m intensity=active");
  });

  it("flags heart-rate targets that had no reference", () => {
    const steps: Step[] = [step({ target: { type: "hr", zone: "Z2", low: 140, high: 150 } })];
    expect(missingHrRef(steps, noHr)).toBe(true);
    expect(missingHrRef(steps, hr)).toBe(false);
    expect(missingHrRef([step({})], noHr)).toBe(false);
  });

  it("sends only structured runs, rides and swims", () => {
    expect(syncable({ sport: "run", structure: [step({})] })).toBe(true);
    expect(syncable({ sport: "run", structure: [] })).toBe(false);
    expect(syncable({ sport: "strength", structure: [step({})] })).toBe(false);
  });
});
