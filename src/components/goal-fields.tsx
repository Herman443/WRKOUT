"use client";

import { useState, type ReactNode } from "react";
import { DEFAULT_GOAL_DISTANCE, GOAL_DISTANCES } from "@/lib/forms";
import { GOAL_SPORTS, type GoalSportChoice } from "@/lib/training/sport";
import { Field, inputClass } from "./ui";

const SPORT_LABEL: Record<GoalSportChoice, string> = { run: "Running", bike: "Cycling", other: "Other" };
const EVENT_PLACEHOLDER: Record<GoalSportChoice, string> = {
  run: "Oslo Half Marathon",
  bike: "Styrkeprøven",
  other: "Birkebeinerrennet",
};

export interface GoalDefaults {
  sport: GoalSportChoice;
  activity: string;
  openEnded: boolean;
}

/** One option of a segmented radio group. */
function Choice({ name, value, checked, onChange, children }: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  return (
    <label>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="peer sr-only" />
      <span className="block rounded-xl border border-line bg-paper py-3 text-center peer-checked:border-ink peer-checked:bg-ink peer-checked:text-fog peer-focus-visible:outline-2">
        {children}
      </span>
    </label>
  );
}

/** What the plan is for: an activity (or the athlete's own), and an event or no end date. */
export function GoalFields({ minDate, sport, onSportChange, defaults }: {
  minDate: string;
  sport: GoalSportChoice;
  onSportChange: (sport: GoalSportChoice) => void;
  defaults: GoalDefaults;
}) {
  const [openEnded, setOpenEnded] = useState(defaults.openEnded);
  const [distance, setDistance] = useState<string>(DEFAULT_GOAL_DISTANCE[sport]);
  const options = GOAL_DISTANCES[sport];
  return (
    <fieldset className="space-y-4">
      <legend className="text-lg font-semibold tracking-tight">Your plan</legend>
      <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Activity">
        {GOAL_SPORTS.map((s) => (
          <Choice
            key={s}
            name="sport"
            value={s}
            checked={sport === s}
            onChange={() => {
              onSportChange(s);
              setDistance(DEFAULT_GOAL_DISTANCE[s]);
            }}
          >
            {SPORT_LABEL[s]}
          </Choice>
        ))}
      </div>
      {sport === "other" && (
        <Field label="Activity" hint="In your own words, e.g. cross-country skiing, rowing, swimming, padel">
          <input name="activity" required maxLength={60} defaultValue={defaults.activity} className={inputClass} />
        </Field>
      )}

      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Training toward">
        <Choice name="kind" value="event" checked={!openEnded} onChange={() => setOpenEnded(false)}>
          An event
        </Choice>
        <Choice name="kind" value="open" checked={openEnded} onChange={() => setOpenEnded(true)}>
          No end date
        </Choice>
      </div>

      {openEnded ? (
        <>
          <p className="text-sm text-muted">
            No race or date. Your coach plans a few weeks at a time and keeps going, and the plan shows how your fitness and
            training are coming along.
          </p>
          <Field label="What you want from it" hint="Optional, e.g. build a base, get faster over 10 km, stay fit through winter">
            <input name="goalNotes" className={inputClass} />
          </Field>
        </>
      ) : (
        <>
          <Field label="Event">
            <input name="goalName" placeholder={EVENT_PLACEHOLDER[sport]} className={inputClass} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date">
              <input type="date" name="eventDate" required min={minDate} className={inputClass} />
            </Field>
            {options.length > 0 ? (
              <Field label="Distance">
                <select name="distance" value={distance} onChange={(e) => setDistance(e.target.value)} className={inputClass}>
                  {options.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                  <option value="custom">Other distance</option>
                </select>
              </Field>
            ) : (
              <Field label="Distance in km" hint="Optional">
                <input type="hidden" name="distance" value="custom" />
                <input name="customKm" inputMode="decimal" className={inputClass} />
              </Field>
            )}
            {options.length > 0 && distance === "custom" && (
              <Field label="Distance in km">
                <input name="customKm" inputMode="decimal" required className={inputClass} />
              </Field>
            )}
            <Field label="Target time" hint="Optional, h:mm:ss">
              <input name="targetTime" placeholder="1:45:00" className={inputClass} />
            </Field>
          </div>
          <Field label={sport === "other" ? "About the event" : "About the course"} hint="Optional: terrain, surface, conditions">
            <input name="goalNotes" className={inputClass} />
          </Field>
        </>
      )}
    </fieldset>
  );
}
