# WRKOUT

A private, phone-first training app. You pick an activity (running, cycling or any other sport, in your own words) and either an event or no end date, describe your week and where you are now, and Claude builds the plan. Every session you record on your Garmin is logged and analysed automatically, the plan adapts, and you get push notifications.

- **Plans** — for an event, a macro plan (base → build → peak → taper) for every week to event day. With no end date, an open-ended plan: Claude plans eight weeks, adds four more before they run out, and the Plan page shows weekly hours, sessions done and fitness instead of a countdown. Either way, full structured workouts are written about two weeks ahead so they fit how training is actually going.
- **Paces and zones** — Daniels VDOT paces from your race times (or zone 2 pace), Friel heart-rate zones, Coggan power zones.
- **Automatic analysis** — new Garmin activities are pulled every 15 minutes, matched to the plan, scored for compliance and analysed by Claude. Small adjustments to the next days are applied automatically; bigger ones wait for your OK.
- **Weekly review** every Sunday evening, which can also propose updated paces/zones.
- **Treadmill runs** — switch a run session to *Treadmill* and its targets show as belt speed (km/h). A treadmill run's watch distance is treated as a guess (load from heart rate, pace not scored) until you enter what the treadmill showed, in total or lap by lap with incline; incline counts towards load.
- **Live treadmill sessions** — start a planned run (or an unplanned one) on the treadmill in the app. The live screen counts down each step and sets the speed it plans; you nudge speed and incline when you run faster or slower. When the watch's run syncs, its distance, laps (one per step, with the watch's heart rate) and incline come from the session; a session not recorded on the watch becomes an activity of its own.
- **Workouts on the watch** — with an Intervals.icu key set, planned runs, rides and swims for the next 14 days go to your Intervals.icu calendar, which uploads them to Garmin Connect; the watch or bike computer gets them on its next sync, as the day's workout to follow. Pace and power targets are sent as absolute values; heart-rate targets as % of the LTHR (or max HR) set in Intervals.icu, which it turns back into the same bpm. Changes and removals follow within 15 minutes, or straight away after a plan change.
- **Zwift** — switch a ride to *Zwift* on its workout page (it applies to all rides, like *Treadmill* for runs) and rides go to Intervals.icu as virtual rides, which it uploads to Zwift. Zwift follows power only, so every step gets a % of FTP band: effort (RPE) and heart-rate steps are turned into the matching power zone, and warm-up, recovery and cool-down steps get easy power.
- **Coach chat** — tell it about soreness, travel or a bad night and it adapts the plan.
- **App feedback** — the lightbulb in the top corner of every page saves a note about the app, with the page it was written on, for reading back while developing.
- **Claude app connector** — add WRKOUT as a custom connector in the Claude app and talk to Claude about your training. Claude can read your plan and analyses and propose plan changes, which you approve in WRKOUT.

## How it fits together

```
Phone (PWA + Web Push) ─► Next.js on Vercel (wrkout.hermanostengen.com)
                              ├─ Supabase Postgres (schema "wrkout") + pg_cron → /api/cron/tick every 15 min
                              ├─ Garmin Connect Personal API (activities, FIT files, sleep, HRV)
                              ├─ Intervals.icu API (planned workouts → Garmin Connect → watch)
                              ├─ Claude API (claude-opus-5-5)
                              └─ /api/mcp/<secret> ◄─ Claude app custom connector
```

| Path | What lives there |
| --- | --- |
| `src/lib/training/` | Pure training science: VDOT, zones, load (TSS/CTL/ATL/ACWR), matching, compliance, guardrails, change scoping. Unit-tested. |
| `src/lib/ai/` | Coach prompt, context builder, plan generation, activity analysis, weekly review, coach replies. |
| `src/lib/garmin/` | Personal API client, activity mapping, FIT parsing. |
| `src/lib/intervals/` | Intervals.icu client, workout text format, and the two-week calendar sync. |
| `src/lib/mcp/`, `src/app/api/mcp/` | WRKOUT's own MCP server for the Claude app's custom connector. |
| `src/lib/jobs.ts`, `src/lib/tick.ts` | Durable job queue and the 15-minute scheduler. |
| `src/app/` | Pages (Today, Plan, Workout, Activities, Coach, Settings, Onboarding) and API routes. |

### Why it's built this way

- **Garmin is the data source.** Garmin's Personal API (opened October 2026) is free and official, but read-only and pull-only — hence polling. Workouts reach the watch the other way round, through Intervals.icu, whose Garmin connection can upload planned workouts.
- **Guardrails in code, judgement in Claude.** Ramp rate, deload frequency, taper, quality-session caps and hard-day spacing are checked in code; failing plans are sent back to Claude once for a fix.
- **Each long AI step runs in its own function invocation** (job queue), so nothing hits Vercel's 300-second limit.

## Setup

You need: a GitHub repo (this one), and free Vercel and Supabase accounts. You also need a Claude API key (pay-as-you-go) and a Garmin Connect account.

1. **Supabase.** Create a project (Stockholm region is closest). From *Connect* copy:
   - the **transaction pooler** URI (port 6543), as `DATABASE_URL`
   - the **session pooler** URI (port 5432), as `DIRECT_DATABASE_URL`
2. **Secrets.** Run:
   ```bash
   npm install
   ```
   ```bash
   npm run setup:secrets -- "choose-a-good-password"
   ```
   Copy the output plus the values below into `.env.local` (see `.env.example`).
3. **Claude API key.** Get it at console.anthropic.com → API keys and set it as `ANTHROPIC_API_KEY`. Set a monthly spend limit, e.g. $15. To go through a gateway instead, see *Using a Claude gateway* below.
4. **Garmin key.** In Garmin Connect on the web, go to Settings → Personal API and create a key valid for 1 year. Set `GARMIN_API_KEY`, and set `GARMIN_API_KEY_EXPIRES` to its expiry date (you'll get a reminder 14 days before).
5. **Create the tables:**
   ```bash
   npm run db:migrate
   ```
6. **Vercel.**
   - Import the repo.
   - Add every variable from `.env.local`, with `APP_URL=https://wrkout.hermanostengen.com`. Leave out `DATABASE_POOL_MAX`.
   - Deploy.
   - In Project → Domains, add `wrkout.hermanostengen.com` and create the CNAME record it shows (usually `wrkout` → `cname.vercel-dns.com`) at your DNS provider.
7. **Scheduler.** In Supabase → SQL Editor, run `docs/supabase-cron.sql` after putting in your `CRON_SECRET`.
8. **Phone.**
   - Open the site in Safari, then Share → *Add to Home Screen*.
   - Open WRKOUT from the home screen and sign in.
   - In Settings, choose *Turn on notifications*, then *Send a test*.
9. **Claude app connector (optional).** Set `MCP_SECRET` (from `npm run setup:secrets`). Settings then shows the connector URL.
    - In Claude, go to Settings → Connectors → *Add custom connector*, paste the URL, and leave the OAuth fields empty.
    - Then ask Claude about your training. Connectors sync to the phone app.
    - The URL is the only credential. To revoke it, change `MCP_SECRET`.

10. **Workouts to the watch (optional).**
    - Create a free account at intervals.icu and connect Garmin under Settings → Connections, with *Upload planned workouts* turned on.
    - In Intervals.icu, set LTHR (or max HR) for Run and Ride, so heart-rate targets come out in the right bpm.
    - Under Settings → Developer Settings, create an API key and set it as `INTERVALS_API_KEY`.
    - For Zwift, connect it in Intervals.icu too, with *Upload planned workouts* limited to *VirtualRide*, and keep the FTP in Intervals.icu the same as in Zwift.
    - Settings → *Workouts to your watch* shows the last send; *Send now* sends straight away. Only events WRKOUT created are changed or deleted.

Then open the app and choose a plan. Building the plan takes a few minutes, and you'll get a notification when it's ready.

### Checking the integrations

```bash
npm run spike:garmin
```
```bash
npm run try:plan -- 2027-04-25 21097
```

- `spike:garmin` covers the token exchange, recent activities, FIT parsing, and the sleep/HRV fields.
- `try:plan` generates a real plan into the configured database and prints the outline, the checks and the cost. It costs roughly $0.50–1.

### Using a Claude gateway

The Anthropic SDK reads `ANTHROPIC_BASE_URL` plus `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`), so a gateway such as Netlight's LiteLLM proxy needs no code changes:

```
ANTHROPIC_BASE_URL=https://llm.netlight.ai
ANTHROPIC_API_KEY=sk-...
```

Run this to see what the endpoint supports:

```bash
npm run check:claude
```

It sends a few tiny requests and reports:
- the Claude model names the endpoint offers
- whether structured output works (required)
- whether refusal fallbacks and top-level prompt caching work (optional)

Optional features the endpoint rejects are switched off automatically at runtime. If the model name differs, set `COACH_MODEL`.

Notes:
- **Data routing.** Garmin health data is sent to the model. A key in the gateway's `safe-eu-models` group keeps that traffic EU-hosted; `unsafe-all-models` may route it outside the EU.
- **Inherited variables.** A variable already set in your shell overrides `.env.local`. Terminals started from the Claude desktop app inherit its own `ANTHROPIC_BASE_URL`, so run local commands from a regular terminal.
- **Switching later.** To move to a private Claude API key, remove `ANTHROPIC_BASE_URL` and set your own `ANTHROPIC_API_KEY`.

## Reading app feedback

```bash
npm run feedback
```

Prints the open notes from the lightbulb button, read from the database in `.env.local` (production, usually).
- `-- --all` includes notes already marked done; `-- --json` prints JSON.
- `-- --done <id> …` marks notes done; `-- --done` alone marks every open note done.

## Local development

```bash
npm run db:local
```
```bash
npm run db:migrate
```
```bash
npm run seed:demo
```
```bash
npm run dev
```

1. `db:local` starts an embedded Postgres (PGlite) on port 54322. For it, set `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54322/postgres` and `DATABASE_POOL_MAX=1`. All connections share one PGlite session, so a process killed mid-transaction can leave work uncommitted. If local data looks wrong, restart `db:local`.
2. `db:migrate` creates the tables. Run it in another terminal.
3. `seed:demo` (optional) fills the database with a demo plan, activities and a proposal. By default it's a half marathon. `npm run seed:demo -- --open --activity="Cross-country skiing"` seeds a skiing plan with no end date instead; each flag works on its own too.
4. `dev` starts the app.

Other commands:
- `npm test`: unit tests for the training core
- `npm run typecheck`
- `npm run lint`
- `npm run build`

## Running costs

| | Cost |
| --- | --- |
| Vercel Hobby, Supabase free, Garmin Personal API, Web Push | $0 |
| Claude Opus 5.5 | about $3–8/month: ~$0.05–0.15 per analysis, ~$0.30 per weekly review, ~$0.50–1 per full plan |

Current spend is shown in Settings. To use a cheaper model, set `COACH_MODEL=claude-sonnet-5-5`.

## Limits and follow-ups

- Workouts aren't pushed to the watch: the Garmin Personal API is read-only. Options are Garmin's Starter tier (Training API, meant for organisations) or exporting .FIT workouts.
- The Garmin key must be renewed at least yearly.
- Sports other than running and cycling are planned by heart rate and effort. The app has no pace or power zones for them, and the watch records most of them as sport `other`. Triathlon is modelled in the data (workout type `brick`) but can't be chosen yet.
- Supabase pauses free projects after a week without activity. The 15-minute scheduler keeps it awake.
