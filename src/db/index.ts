import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

// A small pool per serverless instance, tuned for Supabase's transaction-mode pooler
// (Supavisor, port 6543):
// - `prepare: false`: the pooler doesn't support prepared statements.
// - `max_pipeline: 1`: Supavisor (before 2.10) never answers queries pipelined on one
//   connection, so pages running several queries at once hang forever.
// - timeouts: a stalled pooler or wrong host fails the request instead of leaving the
//   page on its loading skeleton.
const IDLE_TIMEOUT_SEC = 20;

function connect() {
  const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/wrkout", {
    prepare: false,
    max: Number(process.env.DATABASE_POOL_MAX ?? 3),
    max_pipeline: 1,
    idle_timeout: IDLE_TIMEOUT_SEC,
    connect_timeout: 10,
    queue_timeout: 20,
    query_timeout: 30,
  });
  return { sql, db: drizzle(sql, { schema }), lastUsed: Date.now() };
}

type Pool = ReturnType<typeof connect>;
type Db = Pool["db"];

// Vercel suspends an instance between requests, and timers don't run while it is
// suspended, so `idle_timeout` never closes the pool's connections. The pooler or the
// network drops them in the meantime, and the next request (opening Today, or the page
// re-render after a coach note) fails on a dead socket with "This page couldn't load".
// The wall clock keeps running through a suspension, so a pool unused for longer than its
// own idle timeout, whose connections would have been closed anyway, is replaced with a
// fresh one. Queries still running on the old pool get time to finish.
const globalForDb = globalThis as unknown as { dbPool?: Pool };

function pool(): Pool {
  const now = Date.now();
  let current = globalForDb.dbPool;
  if (!current || now - current.lastUsed > IDLE_TIMEOUT_SEC * 1000) {
    const old = current;
    current = connect();
    // Kept on globalThis in production too: the module may be evaluated more than once
    // per instance, and every copy should share one pool.
    globalForDb.dbPool = current;
    old?.sql.end({ timeout: 30 }).catch(() => {});
  }
  current.lastUsed = now;
  return current;
}

/** Drizzle client; every use goes through a pool that is known not to have gone stale. */
export const db: Db = new Proxy({} as Db, {
  get(_, prop) {
    const target = pool().db;
    const value = Reflect.get(target, prop, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

export { schema };
