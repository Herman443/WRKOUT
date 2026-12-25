"use client";

import { useSearchParams } from "next/navigation";
import Link from "next/link";
import type { ReactNode } from "react";

/** The week is already loaded; selecting a day only changes the visible content. */
export function DaySelection({ days, children }: { days: Record<string, ReactNode>; children: ReactNode }) {
  const day = useSearchParams().get("day");
  return <>{day && Object.hasOwn(days, day) ? days[day] : children}</>;
}

/** Client-side switch of the selected day, without a server round trip. */
function SelectLink({ href, children, ...props }: {
  href: string;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "aria-current"?: "true";
}) {
  return (
    <Link
      {...props}
      href={href}
      scroll={false}
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault();
        window.history.pushState(null, "", href);
      }}
    >
      {children}
    </Link>
  );
}

/** Shown when another day is selected; returns to today's view. */
export function BackToToday() {
  return (
    <SelectLink href="/" className="text-sm text-ink underline decoration-line underline-offset-4">
      Back to today
    </SelectLink>
  );
}

/** Tapping today, or the day already selected, goes back to today's view. */
export function DayLink({ date, selectedDate, dates, children, ...props }: {
  date: string;
  selectedDate: string;
  dates: string[];
  children: ReactNode;
  className: string;
  "aria-label": string;
}) {
  const day = useSearchParams().get("day");
  const chosen = day && dates.includes(day) ? day : null;
  const selected = chosen ?? selectedDate;
  const href = date === selectedDate || date === chosen ? "/" : `/?day=${date}`;
  return (
    <SelectLink {...props} href={href} aria-current={date === selected ? "true" : undefined}>
      {children}
    </SelectLink>
  );
}
