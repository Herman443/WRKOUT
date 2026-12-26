import { Check } from "lucide-react";
import { DayLink } from "./day-selection";
import type { Activity, PlannedWorkout } from "@/db/schema";
import { addDays, formatDay, WEEKDAYS } from "@/lib/dates";
import { sessionsWord } from "@/lib/training/sport";
import { compactDuration } from "@/lib/training/vdot";
import { Silhouette } from "./silhouette";

/** Monday–Sunday, showing what was recorded or the day's planned session. */
export function WeekStrip({ weekStart, today, selectedDate, workouts, done }: {
  weekStart: string;
  today: string;
  selectedDate: string;
  workouts: PlannedWorkout[];
  /** Activities recorded this week, any sport */
  done: Pick<Activity, "id" | "localDate" | "sport" | "name" | "durationSec" | "distanceM" | "startTime">[];
}) {
  const dates = WEEKDAYS.map((_, i) => addDays(weekStart, i));
  return (
    <ol className="week-strip grid grid-cols-7 gap-1">
      {WEEKDAYS.map((d, i) => {
        const date = addDays(weekStart, i);
        const day = workouts.filter((w) => w.date === date && w.status !== "skipped");
        const main = day.find((w) => w.sport !== "strength") ?? day[0];
        // Strength work alone doesn't stand in for a planned session that is still to do.
        const dayDone = done.filter((a) => a.localDate === date);
        const training = dayDone.filter((a) => a.sport !== "strength");
        const shown = training.length ? training : main ? [] : dayDone;
        const first = shown[0];
        const isDone = !!first || main?.status === "completed";
        const faded = main?.status === "missed" || (date < today && !isDone);
        const sameSport = shown.every((a) => a.sport === first?.sport);
        return (
          <li key={date}>
            <DayLink
              date={date}
              selectedDate={selectedDate}
              dates={dates}
              aria-label={formatDay(date, { weekday: "long", day: "numeric", month: "long" })}
              className="week-day flex h-28 flex-col rounded-xl px-1 pt-2 pb-2"
            >
              <div className="flex flex-col items-center gap-1 text-[11px] text-muted">
                <span>{d.slice(0, 2)}</span>
                <span className="num text-xl text-ink">{Number(date.slice(8))}</span>
              </div>
              <div className="mt-auto">
                {first ? (
                  <div className="num text-center text-xs">
                    {shown.length > 1
                      ? `${shown.length} ${sameSport ? sessionsWord(first.sport) : "sessions"}`
                      : first.distanceM
                        ? `${(first.distanceM / 1000).toFixed(1)} km`
                        : compactDuration(first.durationSec)}
                  </div>
                ) : main ? (
                  <Silhouette
                    structure={main.structure}
                    type={main.type}
                    plannedDurationSec={main.plannedDurationSec}
                    height={30}
                    gap={1}
                    muted={faded}
                  />
                ) : (
                  <div className="mb-1 h-1 rounded-full bg-line" aria-hidden />
                )}
              </div>
              <div className="mt-1 flex h-3.5 items-center justify-center text-good">
                {isDone && <Check size={14} strokeWidth={3} aria-label="Done" />}
              </div>
            </DayLink>
          </li>
        );
      })}
    </ol>
  );
}
