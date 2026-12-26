import { setRideSurface, setRunSurface } from "@/app/(app)/actions";
import type { PlannedWorkout } from "@/db/schema";
import { env } from "@/lib/env";
import { getKv } from "@/lib/kv";
import type { RideSurface } from "@/lib/training/sport";
import { formatKmh, kmhFromPace, type RunSurface } from "@/lib/training/treadmill";
import { stepLevel } from "@/lib/training/intensity";
import { flattenSteps, type Target, type WorkoutType } from "@/lib/training/workout-structure";
import { formatPace } from "@/lib/training/vdot";
import { Silhouette } from "./silhouette";
import { StepList } from "./steps";
import { Stat } from "./ui";

function durationStat(sec: number | null) {
  if (!sec) return null;
  const min = Math.round(sec / 60);
  if (min < 100) return { value: String(min), unit: "min" };
  return { value: `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`, unit: "h" };
}

/** The main work target of a session, e.g. "4:15 /km" at threshold. */
function keyTarget(w: PlannedWorkout, treadmill: boolean) {
  const work = flattenSteps(w.structure).filter((s) => s.kind === "work" && s.target.type !== "none");
  // Headline the session's main kind of target, and its hardest step: the fastest pace, or
  // the most watts, heart rate or effort.
  const kind = TARGET_ORDER.find((type) => work.some((s) => s.target.type === type));
  const effort = (t: Target) => (t.type === "pace" ? -(t.low ?? t.high ?? 9999) : (t.high ?? t.low ?? 0));
  const hardest = work.filter((s) => s.target.type === kind).sort((a, b) => effort(b.target) - effort(a.target))[0];
  if (!hardest) return null;
  const t = hardest.target;
  // On easy work the whole band matters (the slow end is fine), so show the range, slowest
  // speed first on the belt. Quality work headlines the faster bound it should reach.
  const easy = stepLevel(hardest, w.type as WorkoutType) <= 2 && t.low && t.high && t.low !== t.high;
  if (t.type === "pace" && easy && treadmill)
    return { value: `${formatKmh(kmhFromPace(t.high!))}–${formatKmh(kmhFromPace(t.low!))}`, unit: "km/h", label: "Work speed" };
  if (t.type === "pace" && easy) return { value: `${formatPace(t.low!)}–${formatPace(t.high!)}`, unit: "/km", label: "Work pace" };
  if (t.type === "pace" && t.low && treadmill) return { value: formatKmh(kmhFromPace(t.low)), unit: "km/h", label: "Work speed" };
  if (t.type === "pace" && t.low) return { value: formatPace(t.low), unit: "/km", label: "Work pace" };
  if (t.type === "power" && t.low) return { value: `${Math.round(t.low)}`, unit: "W", label: t.zone ?? "Power" };
  if (t.type === "hr" && t.high) return { value: `≤${Math.round(t.high)}`, unit: "bpm", label: t.zone ?? "Heart rate" };
  if (t.type === "rpe" && (t.low || t.high)) {
    const value = t.low && t.high && t.low !== t.high ? `${t.low}–${t.high}` : String(t.high ?? t.low);
    return { value, unit: undefined, label: "Effort, RPE" };
  }
  return null;
}

const TARGET_ORDER: Target["type"][] = ["pace", "power", "hr", "rpe"];

function SurfaceToggle({ surface }: { surface: RunSurface }) {
  const option = (value: RunSurface, label: string) => (
    <button
      type="submit"
      name="surface"
      value={value}
      aria-pressed={surface === value}
      className={`surface-option rounded-lg px-3 py-2.5 text-sm font-medium ${surface === value ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
    >
      {label}
    </button>
  );
  return (
    <form action={setRunSurface} className="inline-flex rounded-xl bg-line/60 p-0.5">
      {option("outdoor", "Outside")}
      {option("treadmill", "Treadmill")}
    </form>
  );
}

/** Outside or on Zwift: indoor rides go to Zwift through Intervals.icu, with power targets. */
async function RideSurfaceToggle() {
  const surface = (await getKv<RideSurface>("ride_surface")) ?? "outdoor";
  const option = (value: RideSurface, label: string) => (
    <button
      type="submit"
      name="surface"
      value={value}
      aria-pressed={surface === value}
      className={`surface-option rounded-lg px-3 py-2.5 text-sm font-medium ${surface === value ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
    >
      {label}
    </button>
  );
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2">
      <form action={setRideSurface} className="inline-flex rounded-xl bg-line/60 p-0.5">
        {option("outdoor", "Outside")}
        {option("indoor", "Zwift")}
      </form>
      {surface === "indoor" && <p className="text-sm text-muted">Rides go to Zwift with power as % of FTP.</p>}
    </div>
  );
}

export function WorkoutHero({
  workout,
  compact = false,
  surface,
}: {
  workout: PlannedWorkout;
  compact?: boolean;
  /** Where the athlete runs; for run sessions, "treadmill" shows targets as belt speed. */
  surface?: RunSurface;
}) {
  const isRun = workout.sport === "run";
  const treadmill = isRun && surface === "treadmill";
  // Where a ride happens only matters for what is sent on through Intervals.icu.
  const rideToggle = !compact && workout.sport === "bike" && !!env.intervalsApiKey;
  const d = durationStat(workout.plannedDurationSec);
  const t = keyTarget(workout, treadmill);
  return (
    <div>
      <Silhouette
        structure={workout.structure}
        type={workout.type}
        plannedDurationSec={workout.plannedDurationSec}
        height={compact ? 56 : 104}
        className={compact ? "mt-5" : "workout-profile mt-5"}
      />
      <div className={`mt-5 flex flex-wrap gap-x-6 gap-y-4 ${compact ? "" : "workout-stats"}`}>
        {d && <Stat value={d.value} unit={d.unit} label="Duration" />}
        {workout.plannedDistanceM && <Stat value={(workout.plannedDistanceM / 1000).toFixed(1)} unit="km" label="Distance" />}
        {t && <Stat value={t.value} unit={t.unit} label={t.label} />}
      </div>
      {!compact && (
        <>
          {isRun && surface && (
            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2">
              <SurfaceToggle surface={surface} />
              {treadmill && <p className="text-sm text-muted">Belt speeds. Set 1% incline to match the effort outside.</p>}
            </div>
          )}
          {rideToggle && <RideSurfaceToggle />}
          <div className={(isRun && surface) || rideToggle ? "mt-3" : "mt-6"}>
            <StepList structure={workout.structure} type={workout.type} treadmill={treadmill} />
          </div>
          {workout.purpose && <p className="mt-5 max-w-prose text-[15px] leading-relaxed">{workout.purpose}</p>}
          {workout.description && <p className="mt-2 max-w-prose text-[15px] leading-relaxed text-muted">{workout.description}</p>}
        </>
      )}
    </div>
  );
}
