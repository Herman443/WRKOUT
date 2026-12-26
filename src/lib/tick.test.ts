import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const dbRows = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/db", () => ({ db: { select: () => ({ from: () => ({ where: async () => dbRows }) }) } }));
vi.mock("./env", () => ({ env: {} }));
vi.mock("./ingest", () => ({
  logUnsyncedTreadmillSessions: vi.fn(),
}));
vi.mock("./kv", () => ({ getKv: vi.fn(), setKv: vi.fn() }));
vi.mock("./jobs", () => ({ enqueue: vi.fn(), hasOpenJob: vi.fn(), kickWorker: vi.fn() }));
vi.mock("./plan-store", () => ({ getActivePlan: vi.fn(), getWeeks: vi.fn(), workoutsBetween: vi.fn() }));
vi.mock("./push", () => ({ sendPush: vi.fn() }));

import { enqueue, hasOpenJob } from "./jobs";
import { getKv, setKv } from "./kv";
import { getActivePlan, getWeeks, workoutsBetween } from "./plan-store";
import { sendPush } from "./push";
import { tick } from "./tick";

beforeEach(() => {
  vi.resetAllMocks();
  dbRows.length = 0;
  vi.mocked(getActivePlan).mockResolvedValue({ plan: { id: "plan", status: "active" }, goal: { sport: "run", eventDate: "2027-04-25" } } as Awaited<ReturnType<typeof getActivePlan>>);
  vi.mocked(getWeeks).mockResolvedValue([]);
  vi.mocked(workoutsBetween).mockResolvedValue([
    { id: "run", title: "Easy run", status: "planned", plannedDurationSec: 1800, purpose: "Build endurance." },
  ] as Awaited<ReturnType<typeof workoutsBetween>>);
});

it.each(["2026-11-18T06:00:00Z", "2026-11-18T17:59:00Z", "2026-11-18T19:00:00Z"])("does not send the workout reminder outside 19:00 local: %s", async (time) => {
  await tick(new Date(time));
  expect(sendPush).not.toHaveBeenCalled();
});

it.each([
  ["2026-11-18T18:00:00Z", "2026-11-19"],
  ["2026-07-31T17:00:00Z", "2026-08-01"],
  ["2026-12-31T18:00:00Z", "2027-01-01"],
])("sends tomorrow's workout at 19:00 local: %s", async (time, tomorrow) => {
  await tick(new Date(time));
  expect(workoutsBetween).toHaveBeenCalledWith("plan", tomorrow, tomorrow);
  expect(sendPush).toHaveBeenCalledWith(expect.objectContaining({ title: "Tomorrow: Easy run", url: "/workout/run" }));
});

it("does not repeat the reminder on later scheduler ticks", async () => {
  vi.mocked(getKv).mockResolvedValue("2026-11-18");
  await tick(new Date("2026-11-18T18:15:00Z"));
  expect(sendPush).not.toHaveBeenCalled();
});

it("describes tomorrow's rest day when no workouts are planned", async () => {
  vi.mocked(workoutsBetween).mockResolvedValue([]);
  await tick(new Date("2026-11-18T18:00:00Z"));
  expect(sendPush).toHaveBeenCalledWith(expect.objectContaining({ title: "Rest day", body: "Nothing planned tomorrow. Recover well." }));
  expect(setKv).toHaveBeenCalledWith("evening_push_date", "2026-11-18");
});

describe("weekly review", () => {
  // 2026-11-22 is a Sunday; Oslo is UTC+1 in November.
  const sunday = (hhmm: string) => new Date(`2026-11-22T${hhmm}:00+01:00`);

  it("waits while Sunday's planned workout is not done", async () => {
    await tick(sunday("18:30"));
    expect(enqueue).not.toHaveBeenCalledWith("weekly_review", expect.anything());
  });

  it("runs once Sunday's workouts are done", async () => {
    vi.mocked(workoutsBetween).mockResolvedValue([{ id: "run", title: "Long run", status: "completed" }] as Awaited<ReturnType<typeof workoutsBetween>>);
    await tick(sunday("18:30"));
    expect(enqueue).toHaveBeenCalledWith("weekly_review", { planId: "plan", week: "2026-11-16" });
    expect(setKv).toHaveBeenCalledWith("weekly_review_week", "2026-11-16");
  });

  it("runs at 21:00 even if the workout was not done", async () => {
    await tick(sunday("21:00"));
    expect(enqueue).toHaveBeenCalledWith("weekly_review", { planId: "plan", week: "2026-11-16" });
  });

  it("is redone when an activity from the week arrives after the review", async () => {
    vi.mocked(getKv).mockImplementation(async (key) =>
      key === "weekly_review_last" ? { week: "2026-11-16", startedAt: "2026-11-22T20:00:00Z", analysisId: "a", changeId: null } : null,
    );
    dbRows.push({ createdAt: new Date("2026-11-22T21:30:00Z"), analysisStatus: "done" });
    await tick(new Date("2026-11-22T22:30:00Z"));
    expect(enqueue).toHaveBeenCalledWith("weekly_review", { planId: "plan", week: "2026-11-16" });
    expect(setKv).toHaveBeenCalledWith("weekly_review_redo_for", new Date("2026-11-22T21:30:00Z").getTime());
  });

  it("does not redo a review once the following Monday is over", async () => {
    vi.mocked(getKv).mockImplementation(async (key) =>
      key === "weekly_review_last" ? { week: "2026-11-16", startedAt: "2026-11-22T20:00:00Z", analysisId: "a", changeId: null } : null,
    );
    dbRows.push({ createdAt: new Date("2026-11-24T06:00:00Z"), analysisStatus: "done" });
    await tick(new Date("2026-11-24T08:00:00Z"));
    expect(enqueue).not.toHaveBeenCalledWith("weekly_review", expect.anything());
  });
});

describe("open-ended plans", () => {
  const openPlan = () =>
    vi.mocked(getActivePlan).mockResolvedValue({
      plan: { id: "plan", status: "active" },
      goal: { sport: "other", activity: "Rowing", eventDate: null },
    } as Awaited<ReturnType<typeof getActivePlan>>);
  const weeksUntil = (lastStart: string) =>
    vi.mocked(getWeeks).mockResolvedValue([{ index: 7, startDate: lastStart, detailStatus: "detailed" }] as Awaited<ReturnType<typeof getWeeks>>);

  it("queues the next block when the outline runs out within three weeks", async () => {
    openPlan();
    weeksUntil("2026-11-30");
    await tick(new Date("2026-11-18T10:00:00Z"));
    expect(enqueue).toHaveBeenCalledWith("extend_plan", { planId: "plan" });
    expect(setKv).toHaveBeenCalledWith("open_plan_extend", { after: "2026-11-30", date: "2026-11-18" });
  });

  it("leaves a plan alone while it has enough weeks ahead", async () => {
    openPlan();
    weeksUntil("2026-12-14");
    await tick(new Date("2026-11-18T10:00:00Z"));
    expect(enqueue).not.toHaveBeenCalledWith("extend_plan", expect.anything());
  });

  it("tries a failing extension once a day", async () => {
    openPlan();
    weeksUntil("2026-11-30");
    vi.mocked(getKv).mockImplementation(async (key) => (key === "open_plan_extend" ? { after: "2026-11-30", date: "2026-11-18" } : null));
    await tick(new Date("2026-11-18T10:00:00Z"));
    expect(enqueue).not.toHaveBeenCalledWith("extend_plan", expect.anything());
    vi.mocked(hasOpenJob).mockResolvedValue(false);
    await tick(new Date("2026-11-19T10:00:00Z"));
    expect(enqueue).toHaveBeenCalledWith("extend_plan", { planId: "plan" });
  });

  it("never extends a plan toward an event", async () => {
    weeksUntil("2026-11-30");
    await tick(new Date("2026-11-18T10:00:00Z"));
    expect(enqueue).not.toHaveBeenCalledWith("extend_plan", expect.anything());
  });
});
