import { between, desc } from "drizzle-orm";
import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/auto-refresh";
import { Silhouette } from "@/components/silhouette";
import { PageTitle, Section, Skeleton, Stat, TextLink } from "@/components/ui";
import { db } from "@/db";
import { activities, type PlanWeek } from "@/db/schema";
import { fitnessToday } from "@/lib/ai/context";
import { requireSession } from "@/lib/auth";
import { addDays, diffDays, formatDay, startOfWeek, todayLocal } from "@/lib/dates";
import { getActivePlan, getWeeks, workoutsBetween } from "@/lib/plan-store";
import { activityPhrase } from "@/lib/training/sport";
import { compactDuration, formatDuration } from "@/lib/training/vdot";

export default function PlanPage() {
  return (
    <Suspense fallback={<Skeleton lines={6} />}>
      <Plan />
    </Suspense>
  );
}

const PHASE_TONE: Record<string, string> = {
  base: "bg-ink/15",
  build: "bg-ink/35",
  peak: "bg-ink/60",
  taper: "bg-ink/25",
  race: "bg-ink",
  recovery: "bg-ink/10",
};

const PHASE_NAME: Record<string, string> = {
  base: "Base",
  build: "Build",
  peak: "Peak",
  taper: "Taper",
  race: "Race",
  recovery: "Recovery",
};

/** Weeks of the progress chart; an open-ended plan's list folds away weeks older than four. */
const CHART_WEEKS = 12;
const RECENT_WEEKS = 4;

const longDate = { day: "numeric", month: "long", year: "numeric" } as const;
const hours = (h: number) => (h >= 10 ? Math.round(h).toString() : h.toFixed(1));

async function Plan() {
  await requireSession();
  const active = await getActivePlan();
  if (!active) {
    return (
      <>
        <PageTitle>No plan yet</PageTitle>
        <p className="mt-3 text-muted">
          Choose an event, or just an activity to keep training, and your coach builds the weeks for it.
        </p>
        <Link href="/onboarding" className="mt-6 inline-block rounded-xl bg-ink px-5 py-3 font-medium text-fog">
          Choose a plan
        </Link>
      </>
    );
  }
  const { plan, goal } = active;
  const today = todayLocal();
  const weeks = await getWeeks(plan.id);
  const dateLine = goal.eventDate
    ? formatDay(goal.eventDate, { weekday: "long", ...longDate })
    : `No end date, since ${formatDay(plan.startDate, longDate)}`;

  if (weeks.length === 0) {
    return (
      <>
        <PageTitle sub={dateLine}>{goal.name}</PageTitle>
        <p className="mt-4 text-muted">
          {plan.status === "failed" ? `The plan could not be built: ${plan.error}` : "Your coach is building the plan. This page updates by itself."}
        </p>
        {plan.status === "generating" && <AutoRefresh seconds={8} />}
      </>
    );
  }

  const end = addDays(weeks.at(-1)!.startDate, 6);
  const [workouts, recordedActivities, fitness] = await Promise.all([
    workoutsBetween(plan.id, weeks[0].startDate, end),
    db
      .select({
        id: activities.id,
        localDate: activities.localDate,
        name: activities.name,
        sport: activities.sport,
        durationSec: activities.durationSec,
      })
      .from(activities)
      .where(between(activities.localDate, weeks[0].startDate, end))
      .orderBy(desc(activities.startTime)),
    goal.eventDate ? null : fitnessToday(),
  ]);
  const scheduledActivityIds = new Set(workouts.map((workout) => workout.activityId));
  const schedule = [
    ...workouts.map((workout) => ({
      ...workout,
      href: `/workout/${workout.id}`,
      unplanned: false,
      muted: workout.status === "missed" || workout.status === "skipped",
    })),
    ...recordedActivities
      .filter((activity) => !scheduledActivityIds.has(activity.id))
      .map((activity) => ({
        id: activity.id,
        date: activity.localDate,
        title: activity.name,
        href: `/activities/${activity.id}`,
        unplanned: true,
        status: "completed",
        structure: [],
        type: "easy",
        plannedDurationSec: activity.durationSec,
        muted: true,
      })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const thisWeek = startOfWeek(today);
  const maxHours = Math.max(...weeks.map((w) => w.targetHours), 1);
  const hoursDone = new Map<string, number>();
  for (const a of recordedActivities) {
    if (a.localDate > today) continue;
    const week = startOfWeek(a.localDate);
    hoursDone.set(week, (hoursDone.get(week) ?? 0) + a.durationSec / 3600);
  }

  // Consecutive weeks of the same phase become one timeline segment.
  const segments: { phase: string; count: number }[] = [];
  for (const w of weeks) {
    const last = segments.at(-1);
    if (last && last.phase === w.phase) last.count++;
    else segments.push({ phase: w.phase, count: 1 });
  }
  const currentIndex = weeks.findIndex((w) => w.startDate === thisWeek);
  const started = weeks.filter((w) => w.startDate <= today);

  const renderWeek = (w: PlanWeek) => {
    const weekEnd = addDays(w.startDate, 6);
    const isPast = weekEnd < today;
    const isCurrent = w.startDate === thisWeek;
    const items = schedule.filter((x) => x.date >= w.startDate && x.date <= weekEnd);
    const done = hoursDone.get(w.startDate) ?? 0;
    return (
      <li key={w.id}>
        <details open={isCurrent || (!isPast && w.startDate <= addDays(thisWeek, 7))} className="group rounded-2xl bg-paper">
          <summary className="flex cursor-pointer list-none items-center gap-4 p-4">
            <span className="num w-8 text-2xl">{w.index + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                {PHASE_NAME[w.phase] ?? w.phase}
                {w.isDeload && <span className="font-normal text-muted">, lighter week</span>}
                {isCurrent && <span className="font-normal text-muted">, this week</span>}
              </span>
              <span className="block text-sm text-muted">
                {formatDay(w.startDate, { day: "numeric", month: "short" })}
                {w.targetRunKm ? `, ${Math.round(w.targetRunKm)} km` : ""}
              </span>
              <span className="mt-2 block h-1.5 rounded-full bg-line" aria-hidden>
                <span className="block h-full rounded-full bg-ink/25" style={{ width: `${(w.targetHours / maxHours) * 100}%` }}>
                  <span className="block h-full rounded-full bg-ink" style={{ width: `${Math.min(100, (done / w.targetHours) * 100)}%` }} />
                </span>
              </span>
            </span>
            <span className="num text-right text-lg">
              {w.targetHours.toFixed(1)}
              <span className="ml-0.5 text-sm font-medium text-muted">h</span>
            </span>
          </summary>
          <div className="border-t border-line px-4 pt-2 pb-4">
            <p className="text-sm text-muted">{w.focus}</p>
            {items.length > 0 ? (
              <ul className="mt-2 divide-y divide-line">
                {items.map((x) => (
                  <li key={x.id}>
                    <Link
                      href={x.href}
                      className={`relative isolate grid grid-cols-[2rem_minmax(0,1fr)_3rem] items-center gap-x-3 gap-y-1 py-2.5 ${x.unplanned ? "before:pointer-events-none before:absolute before:inset-y-1 before:-inset-x-2 before:-z-10 before:rounded-lg before:bg-line/35" : ""}`}
                    >
                      <span className="text-sm text-muted">{formatDay(x.date, { weekday: "short" })}</span>
                      <span className={`min-w-0 ${x.status === "skipped" || x.status === "missed" ? "text-muted line-through" : ""}`}>{x.title}</span>
                      <Silhouette
                        structure={x.structure}
                        type={x.type}
                        plannedDurationSec={x.plannedDurationSec}
                        height={18}
                        gap={1}
                        className="col-start-2 row-start-2 w-16"
                        muted={x.muted}
                      />
                      <span className="num col-start-3 row-start-1 text-right">
                        {x.status === "completed" ? "✓" : x.plannedDurationSec ? compactDuration(x.plannedDurationSec) : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted">
                {w.keySessions.length ? `Key sessions: ${w.keySessions.join("; ")}. ` : ""}
                Sessions are written about two weeks ahead, so they fit how training is going.
              </p>
            )}
          </div>
        </details>
      </li>
    );
  };

  // An open-ended plan grows without end, so its older weeks fold away.
  const recentFrom = goal.eventDate ? "" : addDays(thisWeek, -7 * RECENT_WEEKS);
  const earlier = weeks.filter((w) => w.startDate < recentFrom);
  const listed = weeks.filter((w) => w.startDate >= recentFrom);

  return (
    <>
      <PageTitle sub={dateLine}>{goal.name}</PageTitle>
      <div className="mt-6 flex flex-wrap gap-x-8 gap-y-4">
        {goal.eventDate ? (
          <EventStats
            weeksToGo={Math.max(0, Math.ceil(diffDays(today, goal.eventDate) / 7))}
            targetTimeSec={goal.targetTimeSec}
            predictedFinishSec={plan.predictedFinishSec}
          />
        ) : (
          <ProgressStats
            weeksIn={started.length}
            sessions={workouts.filter((w) => w.date < today || w.status === "completed")}
            fitness={fitness}
          />
        )}
      </div>

      <div className="mt-8">
        <div className="relative flex h-3 gap-0.5 overflow-hidden rounded-full">
          {segments.map((s, i) => (
            <div key={i} className={PHASE_TONE[s.phase] ?? "bg-ink/20"} style={{ flexGrow: s.count }} />
          ))}
        </div>
        {currentIndex >= 0 && (
          <div className="relative h-2">
            <div
              className="absolute top-0.5 h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-ink"
              style={{ left: `${((currentIndex + 0.5) / weeks.length) * 100}%` }}
              aria-label="This week"
            />
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted">
          {segments.map((s, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <span aria-hidden className={`size-2.5 shrink-0 rounded-sm ${PHASE_TONE[s.phase] ?? "bg-ink/20"}`} />
              {PHASE_NAME[s.phase] ?? s.phase}
            </div>
          ))}
        </div>
      </div>

      {plan.summary && <p className="mt-6 max-w-prose text-[15px] leading-relaxed text-muted">{plan.summary}</p>}
      {!goal.eventDate && (
        <p className="mt-3 max-w-prose text-sm text-muted">
          Your coach plans a few weeks of {activityPhrase(goal)} at a time and adds the next block before these run out.
        </p>
      )}

      {started.length > 0 && (
        <Section title="Progress">
          <WeeklyHours weeks={started.slice(-CHART_WEEKS)} done={hoursDone} thisWeek={thisWeek} />
        </Section>
      )}

      <Section title="Weeks">
        {earlier.length > 0 && (
          <details className="mb-2">
            <summary className="cursor-pointer py-2 text-sm text-muted">
              {earlier.length} earlier {earlier.length === 1 ? "week" : "weeks"}
            </summary>
            <ol className="mt-2 space-y-2">{earlier.map(renderWeek)}</ol>
          </details>
        )}
        <ol className="space-y-2">{listed.map(renderWeek)}</ol>
      </Section>

      {plan.warnings.length > 0 && (
        <details className="mt-8 text-sm text-muted">
          <summary className="cursor-pointer">Notes from the plan checks ({plan.warnings.length})</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {plan.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-8">
        <TextLink href="/onboarding">Change plan</TextLink>
      </div>
    </>
  );
}

function EventStats({ weeksToGo, targetTimeSec, predictedFinishSec }: {
  weeksToGo: number;
  targetTimeSec: number | null;
  predictedFinishSec: number | null;
}) {
  return (
    <>
      <Stat value={weeksToGo} label={weeksToGo === 1 ? "week to go" : "weeks to go"} />
      {targetTimeSec && <Stat value={formatDuration(targetTimeSec)} label="Target" />}
      {predictedFinishSec && <Stat value={formatDuration(predictedFinishSec)} label="Predicted" />}
    </>
  );
}

/** What an open-ended plan counts instead of a countdown: time in, consistency and fitness. */
function ProgressStats({ weeksIn, sessions, fitness }: {
  weeksIn: number;
  /** Planned sessions that are due by now (or already done) */
  sessions: { status: string }[];
  fitness: Awaited<ReturnType<typeof fitnessToday>> | null;
}) {
  const done = sessions.filter((s) => s.status === "completed").length;
  const ctl = fitness?.ctl ?? null;
  // Fitness (CTL) six weeks ago, for the trend.
  const before = fitness?.series.at(-43)?.ctl ?? null;
  const change = ctl != null && before != null ? Math.round(ctl - before) : null;
  return (
    <>
      <Stat value={weeksIn} label={weeksIn === 1 ? "week in" : "weeks in"} />
      {sessions.length > 0 && <Stat value={`${done}/${sessions.length}`} label="Sessions done" />}
      {ctl != null && (
        <Stat
          value={Math.round(ctl)}
          label={change == null || change === 0 ? "Fitness, steady" : `Fitness, ${change > 0 ? "+" : "−"}${Math.abs(change)} in 6 weeks`}
        />
      )}
    </>
  );
}

/** Hours trained in each recent week as columns, with the week's planned hours as a dashed tick. */
function WeeklyHours({ weeks, done, thisWeek }: { weeks: PlanWeek[]; done: Map<string, number>; thisWeek: string }) {
  const values = weeks.map((w) => ({ week: w, done: done.get(w.startDate) ?? 0 }));
  const top = Math.max(1, ...values.map((v) => Math.max(v.done, v.week.targetHours)));
  const pct = (h: number) => `${(h / top) * 100}%`;
  const latest = values.at(-1)!;
  return (
    <figure>
      <div className="flex pt-5">
        {/* Recessive y-axis: the scale's top and zero, in a gutter so they never cover a column. */}
        <div className="num relative w-9 shrink-0 text-[11px] text-muted" aria-hidden>
          <span className="absolute top-0 -translate-y-1/2">{hours(top)} h</span>
          <span className="absolute bottom-0 translate-y-1/2">0</span>
        </div>
        <div className="relative flex h-24 flex-1 items-end gap-1.5 border-b border-line" role="list" aria-label="Hours trained each week">
          <div className="absolute inset-x-0 top-0 border-t border-line" aria-hidden />
          {values.map(({ week, done: h }) => {
            const current = week.startDate === thisWeek;
            const label = `Week ${week.index + 1}${current ? " (this week, so far)" : ""}: ${hours(h)} h trained of ${hours(week.targetHours)} h planned`;
            return (
              <div key={week.id} role="listitem" tabIndex={0} title={label} aria-label={label} className="relative flex h-full max-w-6 flex-1 items-end justify-center outline-offset-2">
                <div
                  className={`w-full rounded-t-[4px] ${current ? "bg-ink/40" : "bg-ink"}`}
                  style={{ height: h > 0 ? pct(h) : 0, minHeight: h > 0 ? 2 : 0 }}
                  aria-hidden
                />
                <div className="absolute inset-x-0 border-t-[1.5px] border-dashed border-muted" style={{ bottom: pct(week.targetHours) }} aria-hidden />
                {week === latest.week && (
                  <span className="num absolute pb-1 text-xs whitespace-nowrap" style={{ bottom: pct(Math.max(h, week.targetHours)) }}>
                    {hours(h)} h
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="mt-1 flex gap-1.5 pl-9" aria-hidden>
        {values.map(({ week }) => (
          <span key={week.id} className="num max-w-6 flex-1 text-center text-[11px] text-muted">
            {week.index + 1}
          </span>
        ))}
      </div>
      <figcaption className="mt-2 text-sm text-muted">
        Hours trained each week, by plan week. The dashed line is what the week planned
        {latest.week.startDate === thisWeek ? "; this week is still under way" : ""}.
      </figcaption>
    </figure>
  );
}
