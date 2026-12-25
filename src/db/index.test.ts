import { afterEach, beforeEach, expect, it, vi } from "vitest";

const pools: { end: ReturnType<typeof vi.fn> }[] = [];
vi.mock("postgres", () => ({
  default: vi.fn(() => {
    const pool = { end: vi.fn(() => Promise.resolve()) };
    pools.push(pool);
    return pool;
  }),
}));
vi.mock("drizzle-orm/postgres-js", () => ({
  drizzle: (client: unknown) => ({ client, ping() { return this.client; } }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  pools.length = 0;
  delete (globalThis as { dbPool?: unknown }).dbPool;
});
afterEach(() => vi.useRealTimers());

it("keeps one pool while it is in use", async () => {
  const { db } = await import("./index");
  const first = (db as unknown as { ping(): unknown }).ping();
  vi.advanceTimersByTime(15_000);
  expect((db as unknown as { ping(): unknown }).ping()).toBe(first);
  vi.advanceTimersByTime(15_000);
  expect((db as unknown as { ping(): unknown }).ping()).toBe(first);
  expect(pools).toHaveLength(1);
});

it("replaces a pool left idle past its idle timeout, e.g. through a suspension", async () => {
  const { db } = await import("./index");
  const first = (db as unknown as { ping(): unknown }).ping();
  vi.setSystemTime(Date.now() + 5 * 60_000);
  const second = (db as unknown as { ping(): unknown }).ping();
  expect(second).not.toBe(first);
  expect(pools).toHaveLength(2);
  expect(pools[0].end).toHaveBeenCalledWith({ timeout: 30 });
  expect(pools[1].end).not.toHaveBeenCalled();
});
