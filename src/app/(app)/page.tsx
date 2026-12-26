import { and, asc, between, desc, eq, gte, inArray, lte } from "drizzle-orm";
import Link from "next/link";
import { cache, Suspense, type ReactNode } from "react";
import { BackToToday, DaySelection } from "@/components/day-selection";
import { AutoRefresh } from "@/components/auto-refresh";
import { PaceProfile } from "@/components/pace-profile";
import { SubmitButton } from "@/components/submit-button";
import { Panel, PageTitle, Section, Skeleton, StartTreadmill, TextLink } from "@/components/ui";
import { WeekStrip } from "@/components/week-strip";
import { WorkoutHero } from "@/components/workout-hero";
import { db } from "@/db";
import { activities, analyses, dailyHealth, plannedWorkouts } from "@/db/schema";
import { requireSession } from "@/lib/auth";
import { addDays, dateRange, formatDay, localTime, startOfWeek, todayLocal } from "@/lib/dates";
import { getKv } from "@/lib/kv";
import { getActivePlan, workoutsBetween } from "@/lib/plan-store";
import { activityName, activityPhrase, goalSessionSport, sessionLabel } from "@/lib/training/sport";
import { paceTrusted, type RunSurface } from "@/lib/training/treadmill";
import { formatDuration } from "@/lib/training/vdot";
import { retryPlan } from "./actions";

export default function TodayPage() {
  return (
    <Suspense fallback={<Skeleton lines={4} />}>
      <Today />
    </Suspense>
  );
}

async function Today() {
  await requireSession();
  const today = todayLocal();
  const weekStart = startOfWeek(today);
  const weekEnd = addDays(weekStart, 6);
  // Everything recorded this week, whatever the sport.
  const [active, done] = await Promise.all([
    getActivePlan(),
    db.select({
      id: activities.id,
      localDate: activities.localDate,
      sport: activities.sport,
      name: activities.name,
      durationSec: activities.durationSec,
      distanceM: activities.distanceM,
      startTime: activities.startTime,
      laps: activities.laps,
      subSport: activities.subSport,
      extra: activities.extra,
    }).from(activities)
      .where(between(activities.localDate, weekStart, today))
      .orderBy(desc(activities.startTime)),
  ]);
  const dateLine = formatDay(today, { weekday: "long", day: "numeric", month: "long" });
  const doneToday = done.filter((a) => a.localDate === today);
  type Workouts = Parameters<typeof WeekStrip>[0]["workouts"];
  const nextWorkoutCard = (next: Workouts[number], surface?: RunSurface) => (
    <article className="session-feature mt-4">
      <p className="text-sm text-muted">Next workout, {formatDay(next.date)}</p>
      <Link href={`/workout/${next.id}`}>
        <h1 className="text-[30px] leading-tight font-semibold tracking-tight">{next.title}</h1>
      </Link>
      <WorkoutHero workout={next} surface={surface} />
    </article>
  );
  const daySessions = (workouts: Workouts, surface?: RunSurface, selectedDate = today, upcoming: Workouts = []) => {
    const dayDone = done.filter((a) => a.localDate === selectedDate);
    const dayWorkouts = workouts.filter((workout) =>
      workout.date === selectedDate && workout.status !== "skipped" &&
      !dayDone.some((a) => a.id === workout.activityId)
    );
    const title = dayWorkouts.length ? "Sessions" : dayDone.length
      ? selectedDate === today ? "Completed today" : "Completed sessions"
      : "Rest day";
    // On a rest day, point ahead to the next session still to do.
    const next = title === "Rest day"
      ? upcoming.find((w) => w.date > selectedDate && w.date >= today)
      : undefined;
    return (
      <section className="mt-1">
        <h1 className="text-lg font-semibold">{title}</h1>
        <div className="mt-2 space-y-2">
          {dayDone.map((a) => {
            const { hour, minute } = localTime(a.startTime);
            return (
              <Link key={a.id} href={`/activities/${a.id}`} className="block rounded-2xl">
                <Panel>
                  <h2 className="text-xl font-semibold">{a.name}</h2>
                  <p className="text-sm text-muted">
                    {hour}:{String(minute).padStart(2, "0")} · {formatDuration(a.durationSec)}
                    {a.distanceM ? ` · ${(a.distanceM / 1000).toFixed(1)} km` : ""}
                  </p>
                  {a.sport === "run" && <PaceProfile laps={a.laps} estimated={!paceTrusted(a)} />}
                </Panel>
              </Link>
            );
          })}
          {dayWorkouts.map((workout) => (
            <Link
              key={workout.id}
              href={workout.activityId ? `/activities/${workout.activityId}` : `/workout/${workout.id}`}
              className="block rounded-2xl"
            >
              <Panel>
                <h2 className="text-xl font-semibold">{workout.title}</h2>
                <WorkoutHero workout={workout} compact surface={surface} />
              </Panel>
            </Link>
          ))}
        </div>
        {next && nextWorkoutCard(next, surface)}
      </section>
    );
  };
  const completedHero = doneToday.length ? daySessions([]) : null;
  const days = dateRange(weekStart, weekEnd);
  const dayOptions = (workouts: Workouts, surface?: RunSurface, readiness?: ReactNode, upcoming: Workouts = []) =>
    Object.fromEntries(days.map((date) => [date, <div key={date}>
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted">{formatDay(date, { weekday: "long", day: "numeric", month: "long" })}</p>
        {date === today ? readiness : <BackToToday />}
      </div>
      {daySessions(workouts, surface, date, upcoming)}
    </div>]));
  const weekOverview = (workouts: Workouts) => (
    <Section title="This week" action={active && <TextLink href="/plan">Full plan</TextLink>}>
      <WeekStrip weekStart={weekStart} today={today} selectedDate={today} workouts={workouts} done={done} />
    </Section>
  );

  if (!active) {
    return (
      <>
        <DaySelection days={dayOptions([])}>{completedHero || <PageTitle sub={dateLine}>Choose a plan to get started</PageTitle>}</DaySelection>
        <p className="mt-3 max-w-prose text-muted">
          Pick an event, or just an activity to keep training for. Tell the coach about your week and where you are now, and it
          builds the training around it.
        </p>
        <Link href="/onboarding" className="mt-6 inline-block rounded-xl bg-ink px-5 py-3 font-medium text-fog">
          Choose a plan
        </Link>
        {weekOverview([])}
      </>
    );
  }

  const { plan, goal } = active;
  if (plan.status === "generating" || plan.status === "failed") {
    return (
      <>
        <DaySelection days={dayOptions([])}>{completedHero || (
          <PageTitle sub={dateLine}>{plan.status === "failed" ? "The plan could not be built" : "Building your plan"}</PageTitle>
        )}</DaySelection>
        {plan.status === "generating" ? (
          <>
            <p className="mt-3 max-w-prose text-muted">
              Your coach is laying out {goal.eventDate ? `the weeks to ${goal.name}` : `the first weeks of your ${activityPhrase(goal)} training`}, then
              the first two weeks of sessions. This usually takes 3–6 minutes.
            </p>
            <div className="mt-8 flex h-20 items-end gap-1.5" aria-hidden>
              {[34, 50, 70, 50, 86, 34, 50, 100, 34].map((h, i) => (
                <div key={i} className="w-full animate-pulse rounded-[3px] bg-line" style={{ height: `${h}%`, animationDelay: `${i * 120}ms` }} />
              ))}
            </div>
            <AutoRefresh seconds={8} />
          </>
        ) : (
          <>
            <p className="mt-3 max-w-prose text-muted">{plan.error ?? "Something went wrong."}</p>
            <form action={retryPlan} className="mt-6">
              <SubmitButton pendingText="Retrying…">Try again</SubmitButton>
            </form>
          </>
        )}
        {weekOverview([])}
      </>
    );
  }

  const [week, surface, upcoming] = await Promise.all([
    workoutsBetween(plan.id, weekStart, weekEnd),
    getKv<RunSurface>("run_surface").then((s) => s ?? "outdoor"),
    db.select().from(plannedWorkouts).where(and(
      eq(plannedWorkouts.planId, plan.id), gte(plannedWorkouts.date, today),
      goal.eventDate ? lte(plannedWorkouts.date, goal.eventDate) : undefined, eq(plannedWorkouts.status, "planned"),
    )).orderBy(asc(plannedWorkouts.date), asc(plannedWorkouts.createdAt)).limit(30),
  ]);
  const next = upcoming.find((w) => w.date > today);
  const todays = week.filter((w) => w.date === today && w.status !== "skipped");
  // Today's main session: the plan's own activity first, then anything but strength. A sport
  // already trained today doesn't lead again (its session may just not be matched yet).
  const planSport = goalSessionSport(goal);
  const doneSports = new Set(doneToday.map((a) => a.sport));
  const candidates = todays.filter((w) => w.status === "planned" && !doneSports.has(w.sport));
  const main =
    candidates.find((w) => w.sport === planSport) ??
    candidates.find((w) => w.sport !== "strength") ??
    (doneToday.length ? undefined : candidates[0]);
  const otherWorkouts = todays.filter(
    (w) => w.id !== main?.id && (main || w.status !== "completed" || !doneToday.some((a) => a.id === w.activityId)),
  );

  return (
    <>
      <DaySelection days={dayOptions(week, surface, <Suspense><TodayReadiness today={today} /></Suspense>, upcoming)}>
        <div className="flex items-start justify-between gap-4">
          <p className="text-sm text-muted">{dateLine}</p>
          {<Suspense><TodayReadiness today={today} /></Suspense>}
        </div>

        {main ? (
          <article className="session-feature mt-4">
            <Link href={`/workout/${main.id}`}>
              <h1 className="text-[30px] leading-tight font-semibold tracking-tight">{main.title}</h1>
            </Link>
            <p className="mt-1 text-muted">
              {main.key ? "Key session" : sessionKind(main.type)}
              {main.sport !== planSport && main.sport !== "strength" ? `, ${sessionLabel(main.sport, goal).toLowerCase()}` : ""}
            </p>
            <WorkoutHero workout={main} surface={surface} />
            {main.sport === "run" && (
              <div className="mt-6">
                <StartTreadmill workoutId={main.id} quiet={surface !== "treadmill"}>
                  Start on the treadmill
                </StartTreadmill>
              </div>
            )}
          </article>
        ) : completedHero ?? (next ? nextWorkoutCard(next, surface) : (
          <h1 className="mt-1 text-[30px] leading-tight font-semibold tracking-tight">{todays.length ? "Today’s sessions" : "Rest day"}</h1>
        ))}
        {otherWorkouts.length > 0 && (
          <ul className="mt-4 space-y-2 text-sm">
            {otherWorkouts.map((workout) => (
              <li key={workout.id}>
                <TextLink href={`/workout/${workout.id}`}>{workout.title}</TextLink>
              </li>
            ))}
          </ul>
        )}

      </DaySelection>

      {weekOverview(week)}

      <Suspense><LatestAnalysis /></Suspense>

      <p className="mt-10 text-sm text-muted">
        <Link href="/treadmill" className="text-ink underline decoration-line underline-offset-4">
          Treadmill run without a plan
        </Link>
      </p>
      <p className="mt-3 text-sm text-muted">
        {goal.eventDate
          ? `${goal.name}, ${formatDay(goal.eventDate, { day: "numeric", month: "long", year: "numeric" })}`
          : `${activityName(goal)}, no end date`}
      </p>
    </>
  );
}

const getReadiness = cache(async (today: string) => {
  const [health] = await db.select({
    hrvMs: dailyHealth.hrvMs, hrvStatus: dailyHealth.hrvStatus, sleepSec: dailyHealth.sleepSec, sleepScore: dailyHealth.sleepScore,
  }).from(dailyHealth).where(eq(dailyHealth.date, today));
  return health;
});

async function TodayReadiness({ today }: { today: string }) {
  const health = await getReadiness(today);
  return health && <Readiness hrv={health.hrvMs} hrvStatus={health.hrvStatus} sleepSec={health.sleepSec} sleepScore={health.sleepScore} />;
}

async function LatestAnalysis() {
  const [generating, [latest]] = await Promise.all([
    db.select({ id: activities.id }).from(activities)
      .where(inArray(activities.analysisStatus, ["pending", "running"])).limit(1),
    db.select({ kind: analyses.kind, activityId: analyses.activityId, title: analyses.title, score: analyses.score, summary: analyses.summary })
      .from(analyses).orderBy(desc(analyses.createdAt)).limit(1),
  ]);
  return <>
      {generating.length > 0 && (
        <p className="mt-6 text-sm text-muted">
          Analysing your latest session…
          <AutoRefresh seconds={15} />
        </p>
      )}

      {latest && (
        <Section title={latest.kind === "weekly" ? "Weekly review" : "Latest analysis"}>
          <Link href={latest.activityId ? `/activities/${latest.activityId}` : "/coach"} className="block">
            <Panel>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="font-medium">{latest.title}</h3>
                {latest.score != null && <span className="num text-2xl">{latest.score}</span>}
              </div>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{latest.summary}</p>
            </Panel>
          </Link>
        </Section>
      )}

  </>;
}

function sessionKind(type: string) {
  const map: Record<string, string> = {
    easy: "Easy",
    recovery: "Recovery",
    long: "Long session",
    endurance: "Endurance",
    strides: "Easy with strides",
    strength: "Strength",
    cross: "Cross-training",
  };
  return map[type] ?? type.replace("_", " ").replace(/^./, (c) => c.toUpperCase());
}

function Readiness({ hrv, hrvStatus, sleepSec, sleepScore }: {
  hrv: number | null; hrvStatus: string | null; sleepSec: number | null; sleepScore: number | null;
}) {
  const low = hrvStatus && /low|poor|unbalanced/i.test(hrvStatus);
  return (
    <div className="text-right text-sm">
      {hrv && (
        <div className={low ? "text-warn" : "text-ink"}>
          HRV <span className="num">{Math.round(hrv)}</span>
          {hrvStatus && <span className="text-muted"> {hrvStatus.toLowerCase()}</span>}
        </div>
      )}
      {sleepSec && (
        <div className="text-muted">
          Slept <span className="num text-ink">{Math.floor(sleepSec / 3600)}:{String(Math.round((sleepSec % 3600) / 60)).padStart(2, "0")}</span>
          {sleepScore != null && <> · score <span className="num text-ink">{sleepScore}</span></>}
        </div>
      )}
    </div>
  );
}
