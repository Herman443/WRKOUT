"use client";

import { useEffect } from "react";
import { addToTrail, readTrail } from "./nav-trail";

/** Saves where the 404 happened and how it was reached, as an app feedback note. */
export function NotFoundReport() {
  useEffect(() => {
    const trail = readTrail();
    addToTrail(`404 ${location.pathname}${location.search}`);
    const standalone = matchMedia("(display-mode: standalone)").matches || ("standalone" in navigator && navigator.standalone === true);
    void fetch("/api/client-log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        kind: "404",
        url: `${location.pathname}${location.search}`,
        referrer: document.referrer,
        standalone,
        userAgent: navigator.userAgent,
        trail,
      }),
    }).catch(() => {});
  }, []);
  return null;
}

export function ReloadButton() {
  return (
    <button type="button" onClick={() => location.reload()} className="rounded-xl bg-ink px-4 py-2.5 text-sm font-medium text-fog">
      Reload
    </button>
  );
}
