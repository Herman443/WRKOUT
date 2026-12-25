"use client";

import { useState } from "react";

// Shown in place of a page whose server render failed, instead of Next's bare
// "This page couldn't load". The error itself is saved on the server (instrumentation.ts).
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const [retrying, setRetrying] = useState(false);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;
  return (
    <div className="flex min-h-[50dvh] flex-col justify-center">
      <h1 className="text-3xl font-semibold tracking-tight">Couldn&apos;t load this page</h1>
      <p className="mt-2 text-muted">Something went wrong on the server. Trying again usually works.</p>
      <div className="mt-6 flex gap-2">
        <button
          type="button"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            retry();
            // If the retry fails too, this same boundary stays up; let it be pressed again.
            setTimeout(() => setRetrying(false), 3000);
          }}
          className="rounded-xl bg-ink px-4 py-2.5 text-sm font-medium text-fog disabled:opacity-50"
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
        <button
          type="button"
          onClick={() => location.reload()}
          className="rounded-xl border border-line bg-paper px-4 py-2.5 text-sm font-medium text-ink"
        >
          Reload
        </button>
      </div>
      {digest && <p className="mt-6 text-xs text-muted">Error {digest}</p>}
    </div>
  );
}
