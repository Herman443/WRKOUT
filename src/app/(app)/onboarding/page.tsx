import { Suspense } from "react";
import { PlanSetupFields } from "@/components/plan-setup-fields";
import { SubmitButton } from "@/components/submit-button";
import { PageTitle, Skeleton } from "@/components/ui";
import { requireSession } from "@/lib/auth";
import { addDays, todayLocal } from "@/lib/dates";
import { getActivePlan, getProfile } from "@/lib/plan-store";
import { isOpenEnded, sportChoice } from "@/lib/training/sport";
import { startPlan } from "../actions";

export default function OnboardingPage({ searchParams }: PageProps<"/onboarding">) {
  return (
    <Suspense fallback={<Skeleton lines={6} />}>
      <Onboarding searchParams={searchParams} />
    </Suspense>
  );
}

const ERRORS: Record<string, string> = {
  date: "Pick a date at least a week from today.",
  activity: "Say which activity you train for.",
};

async function Onboarding({ searchParams }: Pick<PageProps<"/onboarding">, "searchParams">) {
  await requireSession();
  const [profile, active, params] = await Promise.all([getProfile(), getActivePlan(), searchParams]);
  const goal = active?.goal;
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;
  return (
    <>
      <PageTitle sub={active ? "New plan" : "Welcome"}>What are you training for?</PageTitle>
      {goal && (
        <p className="mt-3 text-sm text-muted">
          Starting a new plan replaces your current one, {goal.name}. Your training history stays.
        </p>
      )}
      <form action={startPlan} className="mt-8">
        <PlanSetupFields
          profile={profile}
          minDate={addDays(todayLocal(), 7)}
          defaults={{
            sport: goal ? sportChoice(goal.sport) : "run",
            activity: goal?.sport === "other" ? (goal.activity ?? "") : "",
            openEnded: goal ? isOpenEnded(goal) : false,
          }}
          notice={error && <p className="mt-2 text-sm text-z5">{error}</p>}
        />
        <SubmitButton pendingText="Starting…" className="mt-10 w-full py-3.5 text-base">
          Build my plan
        </SubmitButton>
        <p className="mt-3 text-center text-sm text-muted">This takes a few minutes. You&apos;ll get a notification when it&apos;s ready.</p>
      </form>
    </>
  );
}
