import { z } from "zod";

// How a workout card looks: chosen in the card editor, carried to the image route as
// query parameters (defaults are left out, so the plain URL is the default card).

export const CARD_THEMES = ["auto", "z1", "z2", "z3", "z4", "z5", "ink", "fog"] as const;
export type CardTheme = (typeof CARD_THEMES)[number];

/**
 * "strava" matches the landscape crop Strava's feed gives activity media (about 1.38:1, the
 * size partner cards show at). "compact" is the lowkey layout; "full" adds the stats block.
 */
export const CARD_FORMATS = {
  strava: { width: 1200, height: 870, label: "Strava", layout: "compact" },
  post: { width: 1080, height: 1350, label: "Post", layout: "full" },
  story: { width: 1080, height: 1920, label: "Story", layout: "full" },
  square: { width: 1080, height: 1080, label: "Square", layout: "compact" },
} as const;
export type CardFormat = keyof typeof CARD_FORMATS;

/** Parts of the card that can be hidden. */
export const CARD_PARTS = {
  subtitle: "Workout type",
  verdict: "Hit / miss",
  band: "Target band",
  labels: "Split paces",
  stats: "Stats",
  hr: "Heart rate",
  date: "Date",
  brand: "WRKOUT mark",
} as const;
export type CardPart = keyof typeof CARD_PARTS;

const partNames = Object.keys(CARD_PARTS) as [CardPart, ...CardPart[]];

export const cardStyleSchema = z.object({
  theme: z.enum(CARD_THEMES).catch("auto"),
  format: z.enum(["strava", "post", "story", "square"]).catch("strava"),
  background: z.enum(["gradient", "flat"]).catch("gradient"),
  bars: z.enum(["round", "square"]).catch("round"),
  /** Replaces the workout title; empty keeps it */
  title: z.string().trim().max(60).catch(""),
  hide: z.array(z.enum(partNames)).catch([]),
});
export type CardStyle = z.infer<typeof cardStyleSchema>;

export const DEFAULT_CARD_STYLE: CardStyle = {
  theme: "auto",
  format: "strava",
  background: "gradient",
  bars: "round",
  title: "",
  hide: [],
};

export function cardStyleFromParams(params: URLSearchParams): CardStyle {
  const hide = params.get("hide");
  return cardStyleSchema.parse({
    theme: params.get("theme") ?? undefined,
    format: params.get("format") ?? undefined,
    background: params.get("background") ?? undefined,
    bars: params.get("bars") ?? undefined,
    title: params.get("title") ?? undefined,
    // One unknown name drops just that name, not the whole list.
    hide: hide ? hide.split(",").filter((p): p is CardPart => p in CARD_PARTS) : undefined,
  });
}

export function cardStyleToParams(style: CardStyle): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of ["theme", "format", "background", "bars", "title"] as const) {
    if (style[key] && style[key] !== DEFAULT_CARD_STYLE[key]) params.set(key, style[key]);
  }
  if (style.hide.length) params.set("hide", [...new Set(style.hide)].sort().join(","));
  return params;
}
