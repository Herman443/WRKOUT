"use client";

import { useState, type ReactNode } from "react";
import type { AthleteProfile } from "@/db/schema";
import { GoalFields, type GoalDefaults } from "./goal-fields";
import { ProfileFields } from "./profile-fields";

/** The new-plan form's fields: the numbers asked for follow the activity picked above them. */
export function PlanSetupFields({ profile, minDate, defaults, notice }: {
  profile: AthleteProfile | null;
  minDate: string;
  defaults: GoalDefaults;
  /** Shown between the goal and the profile, e.g. a validation message */
  notice?: ReactNode;
}) {
  const [sport, setSport] = useState(defaults.sport);
  return (
    <>
      <GoalFields minDate={minDate} sport={sport} onSportChange={setSport} defaults={defaults} />
      {notice}
      <div className="mt-9">
        <ProfileFields profile={profile} sport={sport} />
      </div>
    </>
  );
}
