"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

const STORAGE_KEY = "coach-thread-scroll";
/** How long a position you scrolled to is kept before the thread opens at the newest message again. */
const KEEP_MS = 5 * 60 * 1000;
/** Within this many pixels of the end counts as scrolled all the way down. */
const AT_END_PX = 24;

type Saved = { top: number; at: number };

function readSaved(): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Saved | null;
    return s && Date.now() - s.at < KEEP_MS ? s : null;
  } catch {
    return null;
  }
}

/**
 * Scrollable conversation box. It opens scrolled to the newest message, unless you scrolled
 * somewhere else in it during the last five minutes; then it returns there. A new message
 * (yours or the coach's) scrolls it to the end again.
 */
export function CoachThread({ newestId, children }: { newestId: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const shownNewest = useRef<string | null>(null);

  // Runs on first render, on every new message, and each time the page is shown again: Next
  // keeps pages you navigate away from mounted but hidden (display: none), which resets the
  // box to the top, and re-runs layout effects when it reveals them.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const newMessage = shownNewest.current !== null && shownNewest.current !== newestId;
    shownNewest.current = newestId;
    const saved = newMessage ? null : readSaved();
    if (saved) {
      el.scrollTop = saved.top;
    } else {
      localStorage.removeItem(STORAGE_KEY);
      el.scrollTop = el.scrollHeight;
    }
  }, [newestId]);

  const onScroll = () => {
    const el = box.current;
    // Hiding the page resets the scroll; that is not you scrolling.
    if (!el || el.clientHeight === 0) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= AT_END_PX) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    // Restoring a position fires a scroll event too; only a real move restarts the five minutes.
    const prev = readSaved();
    if (prev && Math.abs(prev.top - el.scrollTop) < 1) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ top: Math.round(el.scrollTop), at: Date.now() } satisfies Saved));
  };

  return (
    <div
      ref={box}
      role="log"
      aria-label="Conversation with your coach"
      tabIndex={0}
      onScroll={onScroll}
      className="max-h-[68dvh] overflow-y-auto overscroll-contain rounded-2xl border border-line p-3"
    >
      {children}
    </div>
  );
}
