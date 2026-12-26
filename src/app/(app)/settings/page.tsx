import { gte, sql } from "drizzle-orm";
import { Suspense } from "react";
import { ProfileFields } from "@/components/profile-fields";
import { PushToggle } from "@/components/push-toggle";
import { SubmitButton } from "@/components/submit-button";
import { ThemeToggle } from "@/components/theme-toggle";
import { PageTitle, Panel, Section, Skeleton, TextLink } from "@/components/ui";
import { db } from "@/db";
import { aiCalls } from "@/db/schema";
import { logout } from "@/app/login/actions";
import { requireSession } from "@/lib/auth";
import { formatDay, TIMEZONE, todayLocal } from "@/lib/dates";
import { env } from "@/lib/env";
import { getKv } from "@/lib/kv";
import { getActivePlan, getMarkers, getProfile } from "@/lib/plan-store";
import { EASY_PACE_WINDOW_DAYS, MIN_RUNS, MIN_SAMPLE_SEC } from "@/lib/training/easy-pace";
import { activityName, activityPhrase, sportChoice } from "@/lib/training/sport";
import { formatPace } from "@/lib/training/vdot";
import type { AthleteZones, Zone } from "@/lib/training/zones";
import { SYNC_DAYS, type SyncStatus } from "@/lib/intervals/sync";
import { saveProfile, sendWorkoutsNow, syncNow } from "../actions";

const oslo = (at: number) => new Date(at).toLocaleString("en-GB", { timeZone: TIMEZONE, dateStyle: "medium", timeStyle: "short" });

const longDate = { day: "numeric", month: "long", year: "numeric" } as const;

const zoneList = (zones: Zone[], unit: string) =>
  zones.map((z, i) => (
    <span key={z.name}>
      {i > 0 && ", "}
      {z.name} <span className="num">{i === 0 ? `under ${z.high + 1}` : i === zones.length - 1 ? `${z.low}+` : `${z.low}–${z.high}`}</span>
    </span>
  )).concat(<span key="unit"> {unit}</span>);

/** Heart-rate zones, which set the targets for activities without pace or power. */
function HeartRateNumbers({ zones }: { zones: Zone[] | null }) {
  if (!zones) return <p className="text-[15px] text-muted">Add your max and resting heart rate, or a threshold heart rate, to get heart-rate zones.</p>;
  return (
    <>
      <p className="text-[15px]">Heart-rate zones: {zoneList(zones, "bpm")}.</p>
      <p className="mt-1 text-sm text-muted">Your sessions are set by heart rate and effort. Zones come from your threshold heart rate when you have one, otherwise from max and resting heart rate.</p>
    </>
  );
}

function BikeNumbers({ zones }: { zones: AthleteZones }) {
  const power = zones.bikePower;
  if (!power) return <HeartRateNumbers zones={zones.bikeHr} />;
  const pick = (name: string) => power.find((z) => z.name.includes(name));
  return (
    <>
      <p className="text-[15px]">
        {(["Endurance", "Sweet spot", "Threshold", "VO2max"] as const).map((name, i) => {
          const z = pick(name);
          return (
            z && (
              <span key={name}>
                {i > 0 && ", "}
                {i === 0 ? name : name.toLowerCase()} <span className="num">{z.low}–{z.high}</span>
              </span>
            )
          );
        })}{" "}
        W.
      </p>
      {zones.bikeHr && <p className="mt-1 text-sm text-muted">Heart-rate zones on the bike: {zoneList(zones.bikeHr, "bpm")}.</p>}
    </>
  );
}

export default function SettingsPage({ searchParams }: PageProps<"/settings">) {
  return (
    <Suspense fallback={<Skeleton lines={6} />}>
      <Settings searchParams={searchParams} />
    </Suspense>
  );
}

async function Settings({ searchParams }: Pick<PageProps<"/settings">, "searchParams">) {
  await requireSession();
  const params = await searchParams;
  const monthStart = new Date(`${todayLocal().slice(0, 7)}-01T00:00:00Z`);
  const [profile, active, lastPoll, sendStatus, [usage]] = await Promise.all([
    getProfile(),
    getActivePlan(),
    getKv<{ at: number }>("garmin_last_poll"),
    getKv<SyncStatus>("intervals_status"),
    db
      .select({ cost: sql<number>`coalesce(sum(${aiCalls.costUsd}), 0)`, calls: sql<number>`count(*)` })
      .from(aiCalls)
      .where(gte(aiCalls.createdAt, monthStart)),
  ]);
  const m = await getMarkers(profile);
  // The plan's activity decides which numbers lead; without a plan, all of them are shown.
  const sport = active ? sportChoice(active.goal.sport) : null;
  const garminConfigured = !!process.env.GARMIN_API_KEY;
  const keyExpires = process.env.GARMIN_API_KEY_EXPIRES;
  const intervalsOn = !!env.intervalsApiKey;
  const connectorUrl = env.mcpSecret ? `${env.appUrl}/api/mcp/${env.mcpSecret}` : null;

  return (
    <>
      <PageTitle>Settings</PageTitle>

      <Section title="Plan">
        {active ? (
          <p className="text-[15px]">
            {active.goal.eventDate
              ? `${active.goal.name} (${activityPhrase(active.goal)}), ${formatDay(active.goal.eventDate, longDate)}.`
              : `${activityName(active.goal)} with no end date, since ${formatDay(active.plan.startDate, longDate)}.`}{" "}
            <TextLink href="/onboarding">Change plan</TextLink>
          </p>
        ) : (
          <TextLink href="/onboarding">Choose a plan</TextLink>
        )}
      </Section>

      <Section title="Notifications">
        <p className="mb-3 text-sm text-muted">Workout analyses, plan changes, workout reminders at 19:00 the evening before and the Sunday review.</p>
        <PushToggle vapidKey={process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? null} />
      </Section>

      <Section title="Appearance">
        <ThemeToggle />
      </Section>

      <Section title="Connections">
        <div className="space-y-3">
          <Panel>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="font-medium">Garmin Connect</h3>
              <span className={`text-sm ${garminConfigured ? "text-good" : "text-warn"}`}>{garminConfigured ? "Connected" : "Not set up"}</span>
            </div>
            <p className="mt-1 text-sm text-muted">
              {garminConfigured
                ? `Checked ${lastPoll ? oslo(lastPoll.at) : "never"}.` +
                  (keyExpires ? ` Key expires ${formatDay(keyExpires, { day: "numeric", month: "long", year: "numeric" })}.` : "")
                : "Add GARMIN_API_KEY in Vercel. Create the key in Garmin Connect, under Settings, Personal API."}
            </p>
            {params.synced !== undefined && (
              <p className="mt-1 text-sm text-ink">
                {params.synced === "0" ? "No new activities." : `${params.synced} new ${params.synced === "1" ? "activity" : "activities"} added.`}
              </p>
            )}
            {garminConfigured && (
              <form action={syncNow} className="mt-3">
                <SubmitButton variant="quiet" pendingText="Syncing…">
                  Sync now
                </SubmitButton>
              </form>
            )}
          </Panel>
          <Panel>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="font-medium">Workouts to your watch</h3>
              <span className={`text-sm ${!intervalsOn ? "text-muted" : sendStatus?.error ? "text-warn" : "text-good"}`}>
                {!intervalsOn ? "Off" : sendStatus?.error ? "Failing" : "On"}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted">
              Planned runs, rides and swims for the next {SYNC_DAYS} days go to your Intervals.icu calendar, which sends them
              to Garmin Connect. Your watch and bike computer get them on their next sync, under the day&apos;s workouts.
            </p>
            {intervalsOn && (
              <p className="mt-1 text-sm text-muted">
                Rides set to Zwift on the workout page go as virtual rides with power as % of FTP. In Intervals.icu, limit the
                Zwift upload to virtual rides, and keep its FTP the same as Zwift&apos;s.
              </p>
            )}
            {intervalsOn ? (
              <>
                {sendStatus && (
                  <p className="mt-1 text-sm text-muted">
                    Last sent {oslo(sendStatus.at)}: {sendStatus.sent} {sendStatus.sent === 1 ? "workout" : "workouts"} on the
                    calendar.
                  </p>
                )}
                {sendStatus?.error && <p className="mt-1 break-words text-sm text-warn">{sendStatus.error}</p>}
                {sendStatus && sendStatus.missingHr.length > 0 && (
                  <p className="mt-1 text-sm text-warn">
                    Heart-rate targets were left off ({sendStatus.missingHr.join(", ")}): set LTHR or max HR for that sport in
                    Intervals.icu.
                  </p>
                )}
                {params.sent === "busy" && <p className="mt-1 text-sm text-ink">Already sending, try again in a minute.</p>}
                <form action={sendWorkoutsNow} className="mt-3">
                  <SubmitButton variant="quiet" pendingText="Sending…">
                    Send now
                  </SubmitButton>
                </form>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">
                Set INTERVALS_API_KEY in Vercel. Create the key in Intervals.icu under Settings, Developer, and turn on
                uploading planned workouts in its Garmin connection.
              </p>
            )}
          </Panel>
          <Panel>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="font-medium">Claude app connector</h3>
              <span className={`text-sm ${connectorUrl ? "text-good" : "text-muted"}`}>{connectorUrl ? "On" : "Off"}</span>
            </div>
            <p className="mt-1 text-sm text-muted">
              Talk to Claude about your training. In Claude, add a custom connector with this URL. Claude can read your
              plan and analyses and propose changes, which you approve here.
            </p>
            {connectorUrl ? (
              <>
                <p className="mt-3 break-all rounded-xl bg-fog px-3 py-2 font-mono text-xs select-all">{connectorUrl}</p>
                <p className="mt-1 text-sm text-warn">Anyone with this URL can read your training data. To revoke it, change MCP_SECRET.</p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">Set MCP_SECRET in Vercel to turn it on.</p>
            )}
          </Panel>
        </div>
      </Section>

      <Section title="Your numbers">
        {sport === "bike" ? (
          <BikeNumbers zones={m.zones} />
        ) : sport === "other" ? (
          <HeartRateNumbers zones={m.zones.runHr} />
        ) : m.zones.runPaces ? (
          <>
            <p className="text-[15px]">
              Recovery <span className="num">{formatPace(m.zones.runPaces.recovery[0])}–{formatPace(m.zones.runPaces.recovery[1])}</span>, easy{" "}
              <span className="num">{formatPace(m.zones.runPaces.easy[0])}–{formatPace(m.zones.runPaces.easy[1])}</span>, threshold{" "}
              <span className="num">{formatPace(m.zones.runPaces.threshold)}</span>, interval{" "}
              <span className="num">{formatPace(m.zones.runPaces.interval)}</span> per km
              {m.vdot && <span className="text-muted"> (VDOT {m.vdot.toFixed(1)} from {m.vdotSource})</span>}.
            </p>
            <p className="mt-1 text-sm text-muted">
              {m.learnedEasyPace
                ? `Easy pace is learned from your last ${m.learnedEasyPace.runs} easy runs (${Math.round(m.learnedEasyPace.sampleSec / 60)} min with heart rate in Z2), so it follows your fitness.`
                : `Easy pace ${m.easyPaceSource === "zone 2 pace" ? "starts at your zone 2 pace" : "comes from your VDOT"} for now. ${m.zones.runHr ? "Once" : "Set heart-rate zones; then, once"} the last ${EASY_PACE_WINDOW_DAYS / 7} weeks hold ${MIN_RUNS} easy runs and ${MIN_SAMPLE_SEC / 60} min with heart rate in Z2, it is learned from them.`}
            </p>
          </>
        ) : (
          <p className="text-[15px] text-muted">Add a recent race time or your zone 2 pace to get personal paces.</p>
        )}
        {params.saved === "profile" && <p className="mt-2 text-sm text-good">Saved.</p>}
        <form action={saveProfile} className="mt-6">
          <ProfileFields profile={profile} sport={sport} />
          <SubmitButton pendingText="Saving…" className="mt-8 w-full py-3">
            Save
          </SubmitButton>
        </form>
      </Section>

      <Section title="AI usage this month">
        <p className="text-[15px]">
          <span className="num text-2xl">${Number(usage?.cost ?? 0).toFixed(2)}</span>
          <span className="text-muted"> across {usage?.calls ?? 0} requests to Claude</span>
        </p>
      </Section>

      <form action={logout} className="mt-10">
        <SubmitButton variant="quiet">Sign out</SubmitButton>
      </form>
    </>
  );
}
