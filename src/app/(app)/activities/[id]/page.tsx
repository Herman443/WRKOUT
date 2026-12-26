import { and, desc, eq, ne } from "drizzle-orm";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/auto-refresh";
import { PaceProfile } from "@/components/pace-profile";
import { RecordedRuns } from "@/components/recorded-runs";
import { ShareCard } from "@/components/share-card";
import { SubmitButton } from "@/components/submit-button";
import { TreadmillCorrection } from "@/components/treadmill-correction";
import { Field, Panel, Section, Skeleton, Stat, inputClass } from "@/components/ui";
import { db } from "@/db";
import { activities, analyses, planChanges, plannedWorkouts } from "@/db/schema";
import { requireSession } from "@/lib/auth";
import { canDrawCard, cardMetric } from "@/lib/card/metric";
import { formatDay } from "@/lib/dates";
import { activeSec } from "@/lib/training/active-time";
import { typeLevel } from "@/lib/training/intensity";
import { sessionsWord, speedFor } from "@/lib/training/sport";
import { averageIncline, formatKmh, isTreadmill, paceTrusted } from "@/lib/training/treadmill";
import { formatDuration, formatPace } from "@/lib/training/vdot";
import type { WorkoutType } from "@/lib/training/workout-structure";
import { saveFeedback } from "../../actions";

export default function ActivityPage({ params }: PageProps<"/activities/[id]">) {
  return (
    <Suspense fallback={<Skeleton lines={5} />}>
      <ActivityView params={params} />
    </Suspense>
  );
}

async function ActivityView({ params }: Pick<PageProps<"/activities/[id]">, "params">) {
  await requireSession();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [[a], [analysis]] = await Promise.all([
    db.select().from(activities).where(eq(activities.id, id)),
    db.select().from(analyses).where(eq(analyses.activityId, id)).orderBy(desc(analyses.createdAt)).limit(1),
  ]);
  if (!a) notFound();
  const runSec = activeSec(a);
  const pace = a.sport === "run" && a.distanceM ? runSec / (a.distanceM / 1000) : null;
  // Rides and other distance sports by speed, swims by pace per 100 m.
  const speed = a.sport === "run" ? null : speedFor(a.sport, runSec, a.distanceM);
  const lapPower = a.sport === "bike" && a.laps.some((l) => l.avgPower);
  const working = a.analysisStatus === "pending" || a.analysisStatus === "running";
  const treadmill = a.sport === "run" && isTreadmill(a.subSport);
  const guessed = treadmill && !paceTrusted(a);
  const incline = treadmill ? averageIncline(a.laps) : null;
  const lapIncline = a.laps.some((l) => l.inclinePct != null);
  const [[planned], [change], otherRuns] = await Promise.all([
    a.plannedWorkoutId ? db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, a.plannedWorkoutId)) : [],
    analysis?.changeId ? db.select().from(planChanges).where(eq(planChanges.id, analysis.changeId)) : [],
    db.select({
      id: activities.id,
      localDate: activities.localDate,
      name: activities.name,
      startTime: activities.startTime,
      distanceM: activities.distanceM,
      durationSec: activities.durationSec,
    }).from(activities)
      .where(and(eq(activities.localDate, a.localDate), eq(activities.sport, a.sport), ne(activities.id, id)))
      .orderBy(desc(activities.startTime)),
  ]);

  return (
    <>
      <Link href="/activities" className="-ml-1 inline-flex items-center gap-0.5 text-sm text-muted">
        <ChevronLeft size={18} aria-hidden /> Activities
      </Link>
      <p className="mt-3 text-sm text-muted">
        {formatDay(a.localDate, { weekday: "long", day: "numeric", month: "long" })}
        {planned && (
          <>
            , planned as{" "}
            <Link href={`/workout/${planned.id}`} className="text-ink underline decoration-line underline-offset-4">
              {planned.title}
            </Link>
          </>
        )}
      </p>
      <h1 className="mt-0.5 text-[30px] leading-tight font-semibold tracking-tight">{a.name}</h1>

      <div className="mt-6 grid grid-cols-3 gap-y-5">
        {a.distanceM && <Stat value={(a.distanceM / 1000).toFixed(2)} unit="km" label={guessed ? "Watch's guess" : "Distance"} />}
        <Stat value={formatDuration(runSec)} label="Time" />
        {pace && <Stat value={formatPace(pace)} unit="/km" label="Pace" />}
        {treadmill && pace && <Stat value={formatKmh(3600 / pace)} unit="km/h" label="Belt speed" />}
        {incline != null && <Stat value={incline} unit="%" label="Incline" />}
        {speed && <Stat value={speed.value} unit={speed.unit} label={speed.label} />}
        {a.avgHr && <Stat value={a.avgHr} unit="bpm" label="Avg heart rate" />}
        {a.normalizedPowerW && <Stat value={a.normalizedPowerW} unit="W" label="Normalised power" />}
        {a.load != null && <Stat value={Math.round(a.load)} label="Training load" />}
        {a.compliance && <Stat value={a.compliance.score} label="Plan match" />}
      </div>

      {a.sport === "run" && <PaceProfile laps={a.laps} estimated={guessed} />}
      {canDrawCard(a) && (
        <ShareCard
          activityId={a.id}
          filename={`wrkout-${a.localDate}.png`}
          version={`${a.distanceM ?? 0}-${a.plannedWorkoutId ?? ""}-${a.laps.length}`}
          defaultTitle={planned?.title ?? a.name}
          level={planned ? typeLevel(planned.type as WorkoutType) : 2}
          metric={cardMetric(a.sport, a.distanceM)}
          judged={!!planned}
        />
      )}
      {otherRuns.length > 0 && (
        <Section title={`Other ${sessionsWord(a.sport)} that day`}>
          <RecordedRuns runs={otherRuns} />
        </Section>
      )}

      {treadmill && guessed && <TreadmillCorrection activity={a} />}

      <Section title="Coach's analysis">
        {working ? (
          // Checked first, so a re-analysis hides the old take instead of showing it until the new one lands.
          <p className="text-muted">
            Your coach is looking at this workout…
            <AutoRefresh seconds={5} />
          </p>
        ) : analysis ? (
          <Panel>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="font-medium">{analysis.title}</h3>
              {analysis.score != null && <span className="num text-3xl">{analysis.score}</span>}
            </div>
            <p className="mt-2 text-[15px] leading-relaxed">{analysis.summary}</p>
            {analysis.highlights.length > 0 && (
              <ul className="mt-3 space-y-1 text-[15px]">
                {analysis.highlights.map((h, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-good" aria-hidden />
                    {h}
                  </li>
                ))}
              </ul>
            )}
            {analysis.concerns.length > 0 && (
              <ul className="mt-2 space-y-1 text-[15px]">
                {analysis.concerns.map((h, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-warn" aria-hidden />
                    {h}
                  </li>
                ))}
              </ul>
            )}
            {change && (
              <p className="mt-3 border-t border-line pt-3 text-sm text-muted">
                {change.status === "applied" ? "Plan adjusted: " : change.status === "pending" ? "Suggested change, waiting for you: " : "Suggested: "}
                {change.rationale}
                {change.status === "pending" && (
                  <>
                    {" "}
                    <Link href="/coach" className="text-ink underline decoration-line underline-offset-4">
                      Review
                    </Link>
                  </>
                )}
              </p>
            )}
          </Panel>
        ) : (
          <p className="text-muted">
            {a.analysisStatus === "failed" ? "The analysis failed. Save feedback below to try again." : "Older sessions are logged without an analysis."}
          </p>
        )}
      </Section>

      <Section title="How did it feel?">
        <form action={saveFeedback} className="space-y-3">
          <input type="hidden" name="id" value={a.id} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Effort, 1–10">
              <input name="rpe" type="number" min={1} max={10} defaultValue={a.rpe ?? ""} className={inputClass} />
            </Field>
            <Field label="Feel">
              <select name="feel" defaultValue={a.feel ?? ""} className={inputClass}>
                <option value="">Choose</option>
                <option value="great">Great</option>
                <option value="good">Good</option>
                <option value="ok">OK</option>
                <option value="tired">Tired</option>
                <option value="sore">Sore or niggly</option>
                <option value="ill">Unwell</option>
              </select>
            </Field>
          </div>
          <Field label="Notes">
            <textarea name="notes" rows={2} defaultValue={a.notes ?? ""} className={inputClass} />
          </Field>
          <div className="flex gap-2">
            <SubmitButton variant="quiet" pendingText="Saving…">
              Save
            </SubmitButton>
            <SubmitButton name="reanalyze" value="1" pendingText="Sending…">
              Save and re-analyse
            </SubmitButton>
          </div>
        </form>
      </Section>

      {a.laps.length > 1 && (
        <Section title="Laps">
          <table className="w-full text-right">
            <thead className="text-sm text-muted">
              <tr>
                <th className="py-1 text-left font-normal">Lap</th>
                <th className="font-normal">Time</th>
                <th className="font-normal">Dist</th>
                <th className="font-normal">{lapPower ? "Power" : a.sport === "run" ? "Pace" : a.sport === "swim" ? "/100 m" : "km/h"}</th>
                {treadmill && <th className="font-normal">km/h</th>}
                {lapIncline && <th className="font-normal">Incl.</th>}
                <th className="font-normal">HR</th>
              </tr>
            </thead>
            <tbody className="num">
              {a.laps.map((l, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1.5 text-left">{i + 1}</td>
                  <td>{formatDuration(l.durationSec)}</td>
                  <td>{l.distanceM ? (l.distanceM / 1000).toFixed(2) : ""}</td>
                  <td>{lapPower ? (l.avgPower ? Math.round(l.avgPower) : "") : (speedFor(a.sport, l.durationSec, l.distanceM)?.value ?? "")}</td>
                  {treadmill && <td>{l.distanceM && l.durationSec ? formatKmh(l.distanceM / 1000 / (l.durationSec / 3600)) : ""}</td>}
                  {lapIncline && <td>{l.inclinePct != null ? `${l.inclinePct}%` : ""}</td>}
                  <td>{l.avgHr ? Math.round(l.avgHr) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {treadmill && !guessed && <TreadmillCorrection activity={a} />}
    </>
  );
}
