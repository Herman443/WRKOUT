"use client";

import { RotateCcw, Share, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  CARD_FORMATS,
  CARD_PARTS,
  cardStyleSchema,
  cardStyleToParams,
  DEFAULT_CARD_STYLE,
  type CardPart,
  type CardStyle,
  type CardTheme,
} from "@/lib/card/style";
import type { CardMetric } from "@/lib/card/metric";

// The workout card with its style editor. The PNG is fetched ahead of the tap, so the
// share sheet opens straight from it (iOS drops the user gesture during a download).
// Style choices, except the title, are remembered as the starting point for the next card.

// v2: Strava became the default format, and older saved styles all say "post".
const STORAGE_KEY = "wrkout:card-style:v2";

const THEME_SWATCH: Record<Exclude<CardTheme, "auto">, { label: string; className: string }> = {
  z1: { label: "Recovery blue", className: "bg-z1" },
  z2: { label: "Easy green", className: "bg-z2" },
  z3: { label: "Tempo yellow", className: "bg-z3" },
  z4: { label: "Threshold orange", className: "bg-z4" },
  z5: { label: "Interval red", className: "bg-z5" },
  ink: { label: "Dark", className: "bg-[#14231d]" },
  fog: { label: "Light", className: "bg-[#eef1ee] border border-line" },
};
const SPLIT_LABELS: Record<CardMetric, string> = { pace: "Split paces", swim: "Split paces", speed: "Split speeds", hr: "Split heart rate" };
const LEVEL_SWATCH = ["", "bg-z1", "bg-z2", "bg-z3", "bg-z4", "bg-z5"];
const ASPECT: Record<CardStyle["format"], string> = {
  strava: "aspect-[120/87] max-w-md",
  post: "aspect-[4/5] max-w-sm",
  story: "aspect-[9/16] max-w-[17rem]",
  square: "aspect-square max-w-sm",
};

function savedStyle(): CardStyle {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...cardStyleSchema.parse(JSON.parse(raw)), title: "" } : DEFAULT_CARD_STYLE;
  } catch {
    return DEFAULT_CARD_STYLE;
  }
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-muted">{label}</span>
      <div className="flex rounded-xl border border-line bg-paper p-0.5" role="group" aria-label={label}>
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onChange(v)}
            className={`rounded-[10px] px-3 py-1.5 text-sm ${value === v ? "bg-ink text-fog" : "text-ink"}`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ShareCard({
  activityId,
  filename,
  version,
  defaultTitle,
  level,
  metric,
  judged,
}: {
  activityId: string;
  filename: string;
  version: string;
  defaultTitle: string;
  /** Intensity level 1–5 of the workout, for the "auto" colour swatch */
  level: number;
  /** What the bars show, see card/metric.ts */
  metric: CardMetric;
  /** Planned, so the card can say whether it went to plan */
  judged: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [style, setStyle] = useState<CardStyle>(DEFAULT_CARD_STYLE);
  const [image, setImage] = useState<{ file: File; url: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    // Typing in the title or tapping through options shouldn't fetch on every change.
    const timer = setTimeout(
      async () => {
        setLoading(true);
        setError(false);
        try {
          const query = cardStyleToParams(style);
          query.set("v", version);
          const res = await fetch(`/api/activities/${activityId}/card?${query}`, { signal: ctrl.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const file = new File([await res.blob()], filename, { type: "image/png" });
          if (urlRef.current) URL.revokeObjectURL(urlRef.current);
          const url = URL.createObjectURL(file);
          urlRef.current = url;
          setCanShare(typeof navigator.canShare === "function" && navigator.canShare({ files: [file] }));
          setImage({ file, url });
        } catch {
          if (!ctrl.signal.aborted) setError(true);
        } finally {
          if (!ctrl.signal.aborted) setLoading(false);
        }
      },
      urlRef.current ? 350 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, style, activityId, version, filename]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  function update(patch: Partial<CardStyle>) {
    const next = { ...style, ...patch };
    setStyle(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...next, title: "" }));
    } catch {
      // Private mode: the choice still applies to this card.
    }
  }

  /** Hit/miss needs a plan to judge against, the target band a planned pace. */
  function applies(part: CardPart) {
    if (part === "verdict") return judged;
    if (part === "band") return judged && metric === "pace";
    return true;
  }

  function togglePart(part: CardPart) {
    update({ hide: style.hide.includes(part) ? style.hide.filter((p) => p !== part) : [...style.hide, part] });
  }

  async function share(file: File) {
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setCanShare(false);
    }
  }

  if (!open) {
    return (
      <div className="mt-4">
        <button
          type="button"
          onClick={() => {
            setStyle(savedStyle());
            setOpen(true);
          }}
          className="rounded-xl border border-line bg-paper px-4 py-2.5 text-sm font-medium"
        >
          Workout card
        </button>
      </div>
    );
  }

  return (
    <figure className="mt-4">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- a blob URL, not an optimisable image
        <img
          src={image.url}
          alt={`Workout card with the ${SPLIT_LABELS[metric].toLowerCase()}`}
          className={`w-full rounded-2xl shadow-sm transition-opacity ${ASPECT[style.format]} ${loading ? "opacity-60" : ""}`}
        />
      ) : (
        <div className={`w-full animate-pulse rounded-2xl bg-session ${ASPECT[style.format]}`} aria-label="Drawing the card…" />
      )}
      {error && <p className="mt-2 text-sm text-muted">Couldn&apos;t draw the card. Change an option to try again.</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        {image && canShare && (
          <button
            type="button"
            onClick={() => share(image.file)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2.5 text-sm font-medium text-fog disabled:opacity-50"
          >
            <Share size={16} aria-hidden /> Share or save
          </button>
        )}
        {image && (
          <a
            href={image.url}
            download={filename}
            className={`rounded-xl px-4 py-2.5 text-sm font-medium ${canShare ? "border border-line bg-paper text-ink" : "bg-ink text-fog"}`}
          >
            Download
          </a>
        )}
        <button
          type="button"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper px-4 py-2.5 text-sm font-medium"
        >
          <SlidersHorizontal size={16} aria-hidden /> Edit
        </button>
        <button type="button" onClick={() => setOpen(false)} className="px-2 text-sm text-muted">
          Close
        </button>
      </div>

      {editing && (
        <div className="mt-4 max-w-sm space-y-4 rounded-2xl border border-line bg-paper p-4">
          <div>
            <span className="text-sm text-muted">Colour</span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Colour">
              <button
                type="button"
                aria-pressed={style.theme === "auto"}
                aria-label="Match the workout"
                title="Match the workout"
                onClick={() => update({ theme: "auto" })}
                className={`flex h-9 items-center rounded-full px-3 text-xs font-medium text-ink ring-offset-2 ring-offset-paper ${style.theme === "auto" ? "ring-2 ring-ink" : "border border-line"}`}
              >
                <span className={`mr-1.5 h-4 w-4 rounded-full ${LEVEL_SWATCH[level] ?? "bg-z2"}`} aria-hidden />
                Auto
              </button>
              {(Object.keys(THEME_SWATCH) as (keyof typeof THEME_SWATCH)[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={style.theme === t}
                  aria-label={THEME_SWATCH[t].label}
                  title={THEME_SWATCH[t].label}
                  onClick={() => update({ theme: t })}
                  className={`h-9 w-9 rounded-full ring-offset-2 ring-offset-paper ${THEME_SWATCH[t].className} ${style.theme === t ? "ring-2 ring-ink" : ""}`}
                />
              ))}
            </div>
          </div>

          <Choice
            label="Format"
            value={style.format}
            options={(Object.keys(CARD_FORMATS) as CardStyle["format"][]).map((f) => [f, CARD_FORMATS[f].label])}
            onChange={(format) => update({ format })}
          />
          <Choice
            label="Background"
            value={style.background}
            options={[["gradient", "Gradient"], ["flat", "Flat"]]}
            onChange={(background) => update({ background })}
          />
          <Choice
            label="Bars"
            value={style.bars}
            options={[["round", "Rounded"], ["square", "Square"]]}
            onChange={(bars) => update({ bars })}
          />

          <label className="block">
            <span className="text-sm text-muted">Title</span>
            <input
              value={style.title}
              maxLength={60}
              placeholder={defaultTitle}
              onChange={(e) => update({ title: e.target.value })}
              className="mt-1 w-full rounded-xl border border-line bg-fog px-3 py-2 text-[15px]"
            />
          </label>

          <div>
            <span className="text-sm text-muted">Show</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {(Object.keys(CARD_PARTS) as CardPart[]).filter(applies).map((part) => {
                const on = !style.hide.includes(part);
                return (
                  <button
                    key={part}
                    type="button"
                    aria-pressed={on}
                    onClick={() => togglePart(part)}
                    className={`rounded-full px-3 py-1.5 text-sm ${on ? "bg-ink text-fog" : "border border-line text-muted line-through"}`}
                  >
                    {part === "labels" ? SPLIT_LABELS[metric] : CARD_PARTS[part]}
                  </button>
                );
              })}
            </div>
          </div>

          <button type="button" onClick={() => update(DEFAULT_CARD_STYLE)} className="inline-flex items-center gap-1.5 text-sm text-muted">
            <RotateCcw size={14} aria-hidden /> Reset to default
          </button>
        </div>
      )}
    </figure>
  );
}
