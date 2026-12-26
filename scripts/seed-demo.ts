// Fills a LOCAL database with a realistic demo (profile, half-marathon plan, a few synced
// sessions with analyses, a pending proposal) so the UI can be previewed without Garmin or
// Claude. Refuses to run against anything but localhost.
// Usage: npm run seed:demo
//   -- --open                  an open-ended plan (no event), three weeks under way
//   -- --activity="Rowing"     a plan for another activity, with heart-rate targets
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import * as t from "../src/db/schema";
import { addDays, startOfWeek, todayLocal } from "../src/lib/dates";
import { checkOutline } from "../src/lib/training/guardrails";
import type { WeekOutline } from "../src/lib/training/plan";
import { activityName } from "../src/lib/training/sport";
import { trainingPaces, vdotFromRace } from "../src/lib/training/vdot";
import type { Step, Target } from "../src/lib/training/workout-structure";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("seed:demo only runs against a local DATABASE_URL");
  process.exit(1);
}

const open = process.argv.includes("--open");
const activity = process.argv.find((a) => a.startsWith("--activity="))?.slice("--activity=".length).trim() || null;
const sport = activity ? ("other" as const) : ("run" as const);
const word = activity?.toLowerCase() ?? "run";

const none = { type: "none" as const, zone: null, low: null, high: null };
const today = todayLocal();
const monday = startOfWeek(today);
const vdot = vdotFromRace(10000, 44 * 60 + 30);
const p = trainingPaces(vdot);
// Runs get pace targets; another activity gets heart-rate zones (from max 194, resting 46).
const hr = (zone: string, low: number, high: number): Target => ({ type: "hr", zone, low, high });
const easy: Target = activity ? hr("Z2", 136, 152) : { type: "pace", zone: "Easy", low: Math.round(p.easy[0]), high: Math.round(p.easy[1]) };
const threshold: Target = activity ? hr("Z4", 164, 172) : { type: "pace", zone: "Threshold", low: Math.round(p.threshold - 4), high: Math.round(p.threshold + 4) };
const interval: Target = activity ? hr("Z5", 176, 186) : { type: "pace", zone: "Interval", low: Math.round(p.interval - 3), high: Math.round(p.interval + 3) };
const steady: Target = activity ? hr("Z3", 153, 163) : { type: "pace", zone: "Marathon", low: Math.round(p.marathon - 5), high: Math.round(p.marathon + 5) };

const easySession = (min: number): Step[] => [{ kind: "work", duration: { type: "time", value: min * 60 }, target: easy, note: "Conversational, Z2 heart rate" }];
const thresholdSession: Step[] = [
  { kind: "warmup", duration: { type: "time", value: 900 }, target: easy, note: null },
  {
    kind: "repeat",
    times: 4,
    steps: [
      { kind: "work", duration: { type: "time", value: 480 }, target: threshold, note: null },
      { kind: "recovery", duration: { type: "time", value: 90 }, target: none, note: activity ? "Easy" : "Easy jog" },
    ],
  },
  { kind: "cooldown", duration: { type: "time", value: 600 }, target: easy, note: null },
];
const intervals: Step[] = [
  { kind: "warmup", duration: { type: "time", value: 900 }, target: easy, note: activity ? null : "Include 4 strides" },
  {
    kind: "repeat",
    times: 6,
    steps: [
      { kind: "work", duration: activity ? { type: "time", value: 180 } : { type: "distance", value: 800 }, target: interval, note: null },
      { kind: "recovery", duration: { type: "time", value: 120 }, target: none, note: activity ? "Easy" : "Walk or jog" },
    ],
  },
  { kind: "cooldown", duration: { type: "time", value: 600 }, target: easy, note: null },
];
const longSession = (min: number): Step[] => [
  { kind: "work", duration: { type: "time", value: (min - 15) * 60 }, target: easy, note: "Fuel every 30–40 min" },
  { kind: "work", duration: { type: "time", value: 15 * 60 }, target: steady, note: "Finish steady" },
];

const titles = activity
  ? {
      easy: (min: number) => `Easy ${word} ${min} min`,
      intervals: "6 × 3 min hard",
      threshold: (min: number) => `4 × ${min} min at threshold`,
      long: (min: number) => `Long ${word} ${min} min`,
    }
  : {
      easy: (min: number) => `Easy run ${min} min`,
      intervals: "6 × 800 m at interval pace",
      threshold: (min: number) => `4 × ${min} min at threshold`,
      long: (min: number) => `Long run ${min} min`,
    };

async function main() {
  for (const table of [t.analyses, t.planChanges, t.coachMessages, t.treadmillSessions, t.activities, t.plannedWorkouts, t.planWeeks, t.plans, t.goals, t.dailyHealth, t.jobs, t.kv, t.aiCalls]) {
    await db.delete(table);
  }
  await db.delete(t.athleteProfile);

  await db.insert(t.athleteProfile).values({
    id: 1,
    name: "Herman",
    sex: "male",
    birthYear: 1996,
    weightKg: 74,
    experience: "intermediate",
    maxHr: 194,
    restingHr: 46,
    lthrRun: 174,
    ftp: 255,
    zone2PaceSecPerKm: 340,
    prs: [{ label: "10K", sport: "run", distanceM: 10000, timeSec: 44 * 60 + 30, date: addDays(today, -70) }],
    availability: { days: [0, 1, 3, 4, 6], longDay: 6, weeklyHours: 5.5, weeklyRunKm: 40, weeklyBikeHours: 1, maxWeekdayMinutes: 75, strength: true },
  });

  // An open-ended plan is three weeks under way, so it has some progress to show.
  const pastWeeks = open ? 3 : 0;
  const start = addDays(monday, -7 * pastWeeks);
  const hours = open ? [5, 5.4, 5.8, 4.4, 6, 6.4, 6.8, 5] : [5.5, 5.9, 6.3, 4.8, 6.4, 6.9, 7.3, 5.5, 7.4, 7.9, 8.3, 6.2, 8.4, 8.6, 6.6, 7.6, 5.6, 3.6];
  const phases = open
    ? (["base", "base", "base", "recovery", "build", "build", "build", "recovery"] as const)
    : (["base", "base", "base", "base", "base", "build", "build", "build", "build", "build", "build", "build", "peak", "peak", "peak", "taper", "taper", "race"] as const);
  const eventDate = open ? null : addDays(monday, 7 * (hours.length - 1) + 5);
  const [goal] = await db
    .insert(t.goals)
    .values({
      sport,
      activity,
      name: open ? activityName({ sport, activity }) : activity ? "Birkebeinerrennet" : "Oslo Half Marathon",
      eventDate,
      distanceM: open ? null : activity ? 54000 : 21097,
      targetTimeSec: open ? null : activity ? 4 * 3600 : 95 * 60,
      notes: open ? "Build a bigger aerobic base and get a bit faster" : null,
    })
    .returning();
  const [plan] = await db
    .insert(t.plans)
    .values({
      goalId: goal.id,
      status: "active",
      startDate: start,
      endDate: eventDate,
      summary: open
        ? `Two three-plus-one blocks of ${activity ? word : "running"}: the first builds easy volume with one threshold session a week, the second adds a weekly interval session as the easy hours level off.`
        : "Eighteen weeks from a solid 40 km base to a sub-1:35 half. Base builds easy volume with strides, build adds threshold work every week, and the last block sharpens race pace before a two-week taper.",
      predictedFinishSec: open ? null : 94 * 60 + 40,
    })
    .returning();

  const outline: WeekOutline[] = hours.map((h, i) => ({
    index: i,
    startDate: addDays(start, i * 7),
    phase: phases[i],
    isDeload: open ? phases[i] === "recovery" : [3, 7, 11, 14].includes(i),
    targetHours: h,
    targetRunKm: activity ? null : Math.round(h * 7.2),
    targetBikeHours: null,
    focus:
      phases[i] === "base" ? "Easy volume and one steady session"
      : phases[i] === "build" ? "Threshold work and a longer long session"
      : phases[i] === "peak" ? "Race-pace specificity"
      : phases[i] === "taper" ? "Freshen up, keep some intensity"
      : phases[i] === "recovery" ? "Lighter week to absorb the block"
      : "Race week",
    keySessions: [],
  }));
  const check = checkOutline(outline, open ? null : { sport, distanceM: goal.distanceM, targetTimeSec: goal.targetTimeSec });
  console.log("Demo outline checks:", check.errors.length ? check.errors : "pass");

  const weekRows = await db
    .insert(t.planWeeks)
    .values(outline.map((w) => ({ planId: plan.id, ...w, detailStatus: (w.index < pastWeeks + 2 ? "detailed" : "outline") as "detailed" | "outline" })))
    .returning();

  const w0 = weekRows[pastWeeks].id;
  const w1 = weekRows[pastWeeks + 1].id;
  const mk = (weekId: string, offset: number, type: string, title: string, min: number, structure: Step[], key = false, purpose = "") => ({
    planId: plan.id,
    weekId,
    date: addDays(monday, offset),
    sport,
    type,
    title,
    purpose,
    description: "",
    key,
    plannedDurationSec: min * 60,
    plannedDistanceM: null,
    plannedLoad: Math.round(min * 0.9),
    structure,
  });
  // Earlier weeks of an open-ended plan, all done except one missed easy session.
  const past = Array.from({ length: pastWeeks }, (_, k) => {
    const back = -7 * (pastWeeks - k);
    const weekId = weekRows[k].id;
    const extra = k * 5;
    return [
      mk(weekId, back, "easy", titles.easy(40 + extra), 40 + extra, easySession(40 + extra)),
      mk(weekId, back + 1, "threshold", titles.threshold(6), 55, thresholdSession, true),
      mk(weekId, back + 3, "easy", titles.easy(40), 40, easySession(40)),
      mk(weekId, back + 6, "long", titles.long(75 + extra), 75 + extra, longSession(75 + extra), true),
    ];
  }).flat();
  const workouts = await db
    .insert(t.plannedWorkouts)
    .values([
      ...past,
      mk(w0, 0, "easy", titles.easy(45), 45, easySession(45), false, "Aerobic volume. Keep it truly easy."),
      mk(w0, 1, "intervals", titles.intervals, 58, intervals, true, "VO2max stimulus while legs are fresh."),
      mk(w0, 3, "easy", titles.easy(40), 40, easySession(40), false, "Recovery between quality days."),
      mk(w0, 4, "threshold", titles.threshold(8), 60, thresholdSession, true, "Raises the effort you can hold for an hour. Controlled, not all-out."),
      mk(w0, 6, "long", titles.long(85), 85, longSession(85), true, "Durability, with a steady finish."),
      mk(w1, 7, "easy", titles.easy(45), 45, easySession(45)),
      mk(w1, 8, "intervals", titles.intervals, 60, intervals, true),
      mk(w1, 10, "easy", titles.easy(45), 45, easySession(45)),
      mk(w1, 11, "threshold", titles.threshold(12), 65, thresholdSession, true),
      mk(w1, 13, "long", titles.long(95), 95, longSession(95), true),
    ])
    .returning();

  // Past sessions: this week's Monday and Tuesday done (if already past), and every earlier
  // week of an open-ended plan except its first Thursday.
  const done = workouts.filter(
    (w) =>
      w.date < today &&
      (w.weekId === w0 ? w.type === "intervals" || w.title === titles.easy(45) : w.weekId !== w1 && !(w.weekId === weekRows[0].id && w.date === addDays(start, 3))),
  );
  for (const w of done) {
    const isIntervals = w.type === "intervals";
    const startTime = new Date(`${w.date}T06:30:00Z`);
    const durationSec = isIntervals ? 3534 : (w.plannedDurationSec ?? 2700);
    const kmPerSec = activity ? 0.0042 : 1 / 335;
    const laps = isIntervals
      ? [{ durationSec: 900, distanceM: 2750 }, ...Array.from({ length: 6 }, () => [{ durationSec: 189, distanceM: 800, avgHr: 176 }, { durationSec: 120, distanceM: 260, avgHr: 150 }]).flat(), { durationSec: 600, distanceM: 1800 }]
      : Array.from({ length: Math.max(1, Math.round(durationSec / 335)) }, () => ({ durationSec: 335, distanceM: Math.round(335 * kmPerSec * 1000), avgHr: 142 }));
    const [a] = await db
      .insert(t.activities)
      .values({
        garminId: `demo-${w.id.slice(0, 8)}`,
        source: "garmin",
        startTime,
        localDate: w.date,
        sport,
        subSport: activity ? null : "running",
        name: isIntervals ? `Morning intervals` : `Morning ${word}`,
        durationSec,
        movingSec: durationSec - 40,
        distanceM: isIntervals ? 10700 : Math.round(durationSec * kmPerSec * 1000),
        avgHr: isIntervals ? 158 : 142,
        maxHr: isIntervals ? 183 : 151,
        load: isIntervals ? 78 : Math.round(durationSec / 64),
        loadMethod: activity ? "hr" : "pace",
        laps,
        hrZoneSeconds: isIntervals ? [600, 1300, 500, 700, 434] : [500, durationSec - 650, 150, 0, 0],
        plannedWorkoutId: w.id,
        compliance: isIntervals ? { score: 94, volume: 100, intensity: 96, notes: [] } : { score: 100, volume: 100, intensity: 100, notes: [] },
        analysisStatus: "done",
        rpe: isIntervals ? 8 : 3,
      })
      .returning();
    await db.update(t.plannedWorkouts).set({ status: "completed", activityId: a.id }).where(eq(t.plannedWorkouts.id, w.id));
    await db.insert(t.analyses).values({
      kind: "activity",
      activityId: a.id,
      title: isIntervals ? "Reps right on target" : "Easy session kept easy",
      summary: isIntervals
        ? "All six reps landed on target with even splits, and heart rate recovered well between them. Keep Friday's threshold session controlled."
        : "Ninety percent of the session sat in Z1–Z2, exactly what an easy day should look like.",
      score: isIntervals ? 94 : 98,
      highlights: isIntervals ? ["Even splits across all six reps", "Fast heart-rate recovery between reps"] : ["Disciplined pacing"],
      concerns: isIntervals ? ["RPE 8 is on the high side for rep three onward; sleep tonight matters"] : [],
    });
  }
  const missed = workouts.filter((w) => w.date < today && w.status === "planned" && !done.includes(w));
  for (const w of missed) await db.update(t.plannedWorkouts).set({ status: "missed" }).where(eq(t.plannedWorkouts.id, w.id));

  await db.insert(t.analyses).values({
    kind: "weekly",
    title: "Solid first week back in structure",
    summary: "You hit both key sessions and kept the easy days easy. Load is rising gently (ACWR 1.08). Next week adds a little threshold volume and a ten-minute longer long session.",
    highlights: ["Both key sessions done", "Easy days in Z2"],
    concerns: [],
  });

  const long = workouts.find((w) => w.type === "long" && w.weekId === w0)!;
  await db.insert(t.planChanges).values({
    planId: plan.id,
    trigger: "coach_note",
    scope: "major",
    status: "pending",
    rationale: `You mentioned travelling on Sunday, so the long ${word} moves to Saturday and Friday's threshold set gets lighter to keep a day between hard efforts.`,
    reasons: [`Moves key session "${long.title}"`],
    ops: [{ op: "move", workoutId: long.id, newDate: addDays(monday, 5) }],
  });
  await db.insert(t.coachMessages).values([
    { role: "user", content: `I'm travelling Sunday morning, can we shift the long ${word}?`, createdAt: new Date(Date.now() - 3600_000) },
    { role: "coach", content: "Yes. I'd move it to Saturday and soften Friday's threshold set so you still get a day between hard efforts. Have a look at the proposal above.", createdAt: new Date(Date.now() - 3500_000) },
  ]);
  await db.insert(t.dailyHealth).values({ date: today, sleepSec: 7 * 3600 + 25 * 60, sleepScore: 81, hrvMs: 62, hrvStatus: "BALANCED", restingHr: 46, bodyBattery: 78 });

  console.log(`Seeded a demo ${activity ?? "running"} plan ${open ? "with no end date" : `to ${eventDate}`} with ${workouts.length} workouts.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
