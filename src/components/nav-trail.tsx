"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

// A short record of what happened on this tab (pages visited, forms sent, full reloads),
// kept in sessionStorage so the 404 page can report how it was reached.

const KEY = "wrkout_trail";
const MAX = 15;

export type TrailEntry = { at: string; event: string };

export function readTrail(): TrailEntry[] {
  try {
    const trail = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(trail) ? trail : [];
  } catch {
    return [];
  }
}

export function addToTrail(event: string) {
  try {
    const trail = [...readTrail(), { at: new Date().toISOString(), event }].slice(-MAX);
    sessionStorage.setItem(KEY, JSON.stringify(trail));
  } catch {
    // Private mode or full storage: the trail is only a debugging aid.
  }
}

export function NavTrail() {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => {
    addToTrail(`page ${pathname}${search ? `?${search}` : ""}`);
  }, [pathname, search]);

  useEffect(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    addToTrail(`load (${nav?.type ?? "unknown"}) ${location.pathname}${location.search}`);

    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      const button = e.submitter as HTMLButtonElement | null;
      const label = (button?.textContent || form.getAttribute("aria-label") || "form").trim().slice(0, 40);
      addToTrail(`submit "${label}" on ${location.pathname}`);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") addToTrail(`resumed on ${location.pathname}`);
    };
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return null;
}
