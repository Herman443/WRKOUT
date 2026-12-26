"use client";

import { useLayoutEffect } from "react";
import { applyTheme, readTheme, THEME_KEY } from "@/lib/theme";

/**
 * Keeps <html data-theme> and the browser's theme colour in line with the stored choice.
 * The inline script in the root layout sets the attribute before paint; this re-applies it after
 * React's dev remount clears it, fixes the theme-color tags, and follows changes from other tabs.
 */
export function ThemeSync() {
  useLayoutEffect(() => {
    applyTheme(readTheme());
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) applyTheme(readTheme());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}
