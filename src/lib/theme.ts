// Light or dark, chosen in Settings. "system" (nothing stored) follows the phone.
// The choice lives in localStorage and is applied as data-theme on <html>; globals.css does the rest.

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_KEY = "theme";

/** Browser chrome colours: the --fog of each theme. */
export const THEME_COLORS = { light: "#eef1ee", dark: "#0e1613" } as const;

/** Runs in <head> before first paint, so a forced theme never flashes the system one. */
export const themeScript = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

export function readTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
  // The theme-color tags carry a media query per system theme; a forced theme overrides both.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    const systemTheme = meta.media.includes("dark") ? "dark" : "light";
    meta.content = THEME_COLORS[choice === "system" ? systemTheme : choice];
  });
}

export function saveTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {}
  applyTheme(choice);
}
