import "server-only";
import { env } from "../env";

// Intervals.icu API (https://intervals.icu/api-docs.html). A personal API key from
// intervals.icu/settings, sent as basic auth with the user name "API_KEY". Athlete "0" is
// the key's own athlete.

const BASE_URL = "https://intervals.icu/api/v1";

export class IntervalsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface IntervalsEvent {
  id: number;
  start_date_local: string;
  category: string;
  name?: string;
  type?: string;
  external_id?: string | null;
}

/** What we send for a planned workout. */
export interface IntervalsWorkoutEvent {
  category: "WORKOUT";
  start_date_local: string;
  type: string;
  name: string;
  description: string;
  moving_time?: number;
  indoor?: boolean;
  external_id: string;
}

async function request<T>(method: string, path: string, opts: { params?: Record<string, string>; body?: unknown } = {}) {
  const key = env.intervalsApiKey;
  if (!key) throw new IntervalsError("INTERVALS_API_KEY is not set");
  const url = new URL(`${BASE_URL}/athlete/${encodeURIComponent(env.intervalsAthleteId)}${path}`);
  for (const [k, v] of Object.entries(opts.params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`API_KEY:${key}`).toString("base64")}`,
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new IntervalsError(`Intervals.icu ${method} ${path} failed (${res.status})${text ? `: ${text}` : ""}`, res.status);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export const intervals = {
  /** Planned workouts on the calendar from `oldest` to `newest` (local dates, inclusive). */
  listWorkouts: (oldest: string, newest: string) =>
    request<IntervalsEvent[]>("GET", "/events", { params: { oldest, newest, category: "WORKOUT" } }),
  create: (event: IntervalsWorkoutEvent) => request<IntervalsEvent>("POST", "/events", { params: { upsertOnUid: "false" }, body: event }),
  update: (id: number, event: IntervalsWorkoutEvent) => request<IntervalsEvent>("PUT", `/events/${id}`, { body: event }),
  remove: async (id: number) => {
    try {
      await request<unknown>("DELETE", `/events/${id}`);
    } catch (e) {
      // Already gone (deleted in Intervals.icu): nothing to do.
      if (!(e instanceof IntervalsError && e.status === 404)) throw e;
    }
  },
  /** LTHR and max HR for a sport ("Run", "Ride", "Swim"), or null when it has no settings. */
  sportSettings: async (type: string) => {
    try {
      return await request<{ lthr?: number | null; max_hr?: number | null }>("GET", `/sport-settings/${type}`);
    } catch (e) {
      if (e instanceof IntervalsError && e.status === 404) return null;
      throw e;
    }
  },
};
