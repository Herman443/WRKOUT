"use client";

import { useState, useSyncExternalStore } from "react";
import { readTheme, saveTheme, type ThemeChoice } from "@/lib/theme";

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

const subscribe = () => () => {};

export function ThemeToggle() {
  // The stored choice is only known in the browser; the server renders with nothing selected.
  const stored = useSyncExternalStore(subscribe, readTheme, () => null);
  const [picked, setPicked] = useState<ThemeChoice | null>(null);
  const current = picked ?? stored;

  return (
    <div role="radiogroup" aria-label="Appearance" className="inline-flex rounded-xl bg-line/60 p-0.5">
      {OPTIONS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={current === value}
          onClick={() => {
            saveTheme(value);
            setPicked(value);
          }}
          className={`theme-option rounded-lg px-3 py-2.5 text-sm font-medium ${current === value ? "bg-paper text-ink shadow-sm" : "text-muted"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
