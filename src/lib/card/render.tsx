import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { MIN_JUDGED_M, TOLERANCE_SEC, type SplitReport } from "@/lib/training/splits";
import { formatDuration, formatPace } from "@/lib/training/vdot";
import { CARD_FORMATS, DEFAULT_CARD_STYLE, type CardPart, type CardStyle } from "./style";

// The shareable workout card: split bars on an intensity-coloured background. Satori renders
// it, so styles are inline and every element with several children is a flex box.

export interface CardData {
  title: string;
  subtitle: string;
  date: string;
  /** Intensity level 1–5 (z1–z5), picks the colours */
  level: number;
  distanceM: number | null;
  activeSec: number;
  paceSec: number | null;
  avgHr: number | null;
  report: SplitReport;
  verdict: string | null;
}

const INK = "#14231d";
const WHITE = "#ffffff";
/** The z1–z5 tokens in globals.css */
const ZONE = ["", "#a9bcc6", "#6a9c86", "#e3b23c", "#e06c38", "#be2f4b"];

interface Palette {
  from: string;
  to: string;
  /** Background for the flat style */
  flat: string;
  fg: string;
  /** Bars, as a hex colour drawn at several opacities */
  bar: string;
  /** Target band lines */
  line: string;
  panel: string;
  panelBorder: string;
  shadow: string;
  chipBg: string;
  chipFg: string;
}

/** Colour cards: a gradient around the zone colour, pale bars; text is ink on the light ones. */
const ZONE_PALETTES: Record<number, Pick<Palette, "from" | "to" | "flat" | "fg">> = {
  1: { from: "#c5d3da", to: "#7f97a3", flat: "#a9bcc6", fg: INK },
  2: { from: "#6fa48b", to: "#2f6a51", flat: "#4f8a6f", fg: WHITE },
  3: { from: "#efcb6a", to: "#cf9524", flat: "#e3b23c", fg: INK },
  4: { from: "#e7804c", to: "#b44a1c", flat: "#d9652f", fg: WHITE },
  5: { from: "#d65a72", to: "#8f1f36", flat: "#b02a45", fg: WHITE },
};

function palette(theme: CardStyle["theme"], level: number): Palette {
  const accent = ZONE[level] ?? ZONE[2];
  if (theme === "ink") {
    // Spruce night, with the bars in the workout's zone colour.
    return {
      from: "#1f3329", to: "#0b1310", flat: "#14231d", fg: "#e7eeea", bar: accent, line: "#e7eeea",
      panel: "rgba(255, 255, 255, 0.05)", panelBorder: "rgba(255, 255, 255, 0.10)", shadow: "0 30px 80px rgba(0, 0, 0, 0.35)",
      chipBg: "rgba(255, 255, 255, 0.12)", chipFg: "#e7eeea",
    };
  }
  if (theme === "fog") {
    return {
      from: "#f8faf8", to: "#dde5e0", flat: "#eef1ee", fg: INK, bar: level === 1 ? "#7f97a3" : accent, line: INK,
      panel: "rgba(255, 255, 255, 0.70)", panelBorder: "rgba(20, 35, 29, 0.08)", shadow: "0 30px 80px rgba(20, 35, 29, 0.10)",
      chipBg: INK, chipFg: WHITE,
    };
  }
  const zone = theme === "auto" ? level : Number(theme.slice(1));
  const base = ZONE_PALETTES[zone] ?? ZONE_PALETTES[2];
  return {
    ...base, bar: WHITE, line: WHITE,
    panel: "rgba(255, 255, 255, 0.14)", panelBorder: "rgba(255, 255, 255, 0.28)", shadow: "0 30px 80px rgba(0, 0, 0, 0.18)",
    chipBg: "rgba(20, 35, 29, 0.82)", chipFg: WHITE,
  };
}

const fontFile = (name: string) => readFile(join(process.cwd(), "src/assets/fonts", name));
const fonts = Promise.all([
  fontFile("Archivo-Regular.ttf"),
  fontFile("Archivo-SemiBold.ttf"),
  fontFile("Archivo-ExtraBold.ttf"),
  fontFile("ArchivoNarrow-Bold.ttf"),
]);

const PAD = 60;
const PANEL_PAD = 60;
/** Chart height per format with every part shown; the panel's spare room goes above it. */
const CHART_H: Record<CardStyle["format"], number> = { post: 430, story: 960, square: 220 };
/** Roughly the height each hideable part takes, handed to the chart when it is hidden. */
const PART_H: Partial<Record<CardPart, number>> = { subtitle: 52, verdict: 88, labels: 48, stats: 190 };
const HEADER_H = 94;
/** A one-line title at full size, the layout the chart heights assume */
const ONE_LINE_TITLE_H = 84;
/** Room above the tallest bar for a miss marker */
const MARKER_ROOM = 64;
const LABEL_MAX_LAPS = 10;

function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** Bar height (0–1) from speed, with a floor so small differences still show. */
function heightScale(report: SplitReport) {
  const speeds = report.splits
    .filter((s) => s.role === "work" && s.paceSec && s.distanceM >= MIN_JUDGED_M)
    .map((s) => 1000 / s.paceSec!);
  if (report.band && report.paceChecked)
    speeds.push(1000 / (report.band[0] - TOLERANCE_SEC), 1000 / (report.band[1] + TOLERANCE_SEC));
  if (!speeds.length) return () => 0.6;
  const max = Math.max(...speeds);
  const min = Math.min(...speeds);
  const floor = max > min ? min - (max - min) * 0.35 : min * 0.9;
  return (paceSec: number | null) => {
    if (!paceSec) return 0.08;
    const h = 0.22 + (0.78 * (1000 / paceSec - floor)) / (max - floor);
    return Math.max(0.08, Math.min(1, h));
  };
}

function Arrow({ up, color }: { up: boolean; color: string }) {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24">
      <path
        d={up ? "M12 19V5M5 12l7-7 7 7" : "M12 5v14M5 12l7 7 7-7"}
        stroke={color}
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Stat({ value, unit, label, fg }: { value: string; unit?: string; label: string; fg: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, flexBasis: 0 }}>
      <div style={{ display: "flex", alignItems: "baseline" }}>
        <span style={{ fontFamily: "Archivo Narrow", fontWeight: 700, fontSize: 68, lineHeight: 1 }}>{value}</span>
        {unit && <span style={{ fontSize: 28, marginLeft: 8, color: alpha(fg, 0.75) }}>{unit}</span>}
      </div>
      <span style={{ fontSize: 22, marginTop: 10, letterSpacing: 2, textTransform: "uppercase", color: alpha(fg, 0.7) }}>
        {label}
      </span>
    </div>
  );
}

function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, background: INK, color: WHITE, borderRadius: 12, padding: "10px 18px" }}>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 24 }}>
        {[
          [ZONE[1], 0.4],
          [ZONE[2], 0.6],
          [ZONE[4], 0.9],
          [ZONE[5], 1],
        ].map(([c, h], i) => (
          <div key={i} style={{ width: 6, height: 24 * (h as number), background: c as string, borderRadius: 2 }} />
        ))}
      </div>
      <span style={{ fontSize: 30, fontWeight: 800, letterSpacing: 1 }}>WRKOUT</span>
    </div>
  );
}

function Card({ d, style }: { d: CardData; style: CardStyle }) {
  const p = palette(style.theme, d.level);
  const { fg } = p;
  const { width, height: cardHeight } = CARD_FORMATS[style.format];
  const shown = (part: CardPart) => !style.hide.includes(part);
  const showHeader = shown("brand") || shown("date");
  const title = style.title || d.title;
  const titleSize = title.length > 34 ? 56 : title.length > 20 ? 66 : 80;
  const contentW = width - 2 * PAD - 2 * PANEL_PAD;
  /** A title that wraps takes its extra lines from the chart (Archivo ExtraBold runs ~0.56 em a character). */
  const titleLines = Math.ceil((title.length * titleSize * 0.56) / contentW);
  const chartH =
    CHART_H[style.format] -
    Math.max(0, titleLines * Math.round(titleSize * 1.05) - ONE_LINE_TITLE_H) +
    style.hide.reduce((sum, part) => sum + (PART_H[part] ?? 0), 0) +
    (showHeader ? 0 : HEADER_H);
  const judged = shown("verdict");
  const { report } = d;
  const splits = report.splits;
  const height = heightScale(report);
  const barArea = chartH - MARKER_ROOM;
  const n = splits.length;
  const gap = n > 20 ? 6 : n > 12 ? 10 : 16;
  const radius = style.bars === "square" ? 0 : n > 20 ? 6 : 14;
  const totalSec = splits.reduce((s, x) => s + x.durationSec, 0) || 1;
  // Interval sessions label the reps only, so their recoveries leave room for the text.
  const repsOnly = splits.some((s) => s.role === "rest");
  const labelled = splits.filter((s) => !repsOnly || s.role === "work").length;
  const showLabels = shown("labels") && labelled <= LABEL_MAX_LAPS;
  const band = shown("band") && report.band && report.paceChecked ? report.band : null;
  /** The band as judged, with the tolerance, so a bar inside it is a hit */
  const drawnBand = band ? [band[0] - TOLERANCE_SEC, band[1] + TOLERANCE_SEC] : null;
  const workPaces = splits
    .filter((s) => s.role === "work" && s.paceSec && s.distanceM >= MIN_JUDGED_M)
    .map((s) => s.paceSec!);
  const fastest = workPaces.length ? Math.min(...workPaces) : null;
  const slowest = workPaces.length ? Math.max(...workPaces) : null;
  const stats = [
    d.distanceM ? <Stat key="d" value={(d.distanceM / 1000).toFixed(2)} unit="km" label="Distance" fg={fg} /> : null,
    <Stat key="t" value={formatDuration(d.activeSec)} label="Time" fg={fg} />,
    d.paceSec ? <Stat key="p" value={formatPace(d.paceSec)} unit="/km" label="Pace" fg={fg} /> : null,
    d.avgHr && shown("hr") ? <Stat key="h" value={String(d.avgHr)} unit="bpm" label="Heart rate" fg={fg} /> : null,
  ].filter(Boolean);

  return (
    <div
      style={{
        width,
        height: cardHeight,
        display: "flex",
        flexDirection: "column",
        padding: PAD,
        ...(style.background === "flat"
          ? { backgroundColor: p.flat }
          : { backgroundImage: `linear-gradient(135deg, ${p.from} 0%, ${p.to} 100%)` }),
        color: fg,
        fontFamily: "Archivo",
      }}
    >
      {showHeader && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 36 }}>
          {shown("brand") ? <Brand /> : <div />}
          {shown("date") && <span style={{ fontSize: 30, fontWeight: 600, color: alpha(fg, 0.85) }}>{d.date}</span>}
        </div>
      )}

      <div
        style={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          padding: PANEL_PAD,
          borderRadius: 48,
          background: p.panel,
          border: `2px solid ${p.panelBorder}`,
          boxShadow: p.shadow,
        }}
      >
        <span style={{ fontSize: titleSize, fontWeight: 800, lineHeight: 1.05, letterSpacing: -1 }}>{title}</span>
        {shown("subtitle") && <span style={{ fontSize: 38, marginTop: 14, color: alpha(fg, 0.78) }}>{d.subtitle}</span>}
        {shown("verdict") && d.verdict && (
          <div style={{ display: "flex", marginTop: 28 }}>
            <span style={{ fontSize: 30, fontWeight: 600, background: p.chipBg, color: p.chipFg, borderRadius: 999, padding: "12px 26px" }}>
              {d.verdict}
            </span>
          </div>
        )}

        <div style={{ flexGrow: 1 }} />

        <div style={{ display: "flex", position: "relative", width: contentW, height: chartH }}>
          {drawnBand && (
            <div
              style={{
                position: "absolute",
                left: -16,
                right: -16,
                bottom: height(drawnBand[1]) * barArea,
                height: Math.max(6, (height(drawnBand[0]) - height(drawnBand[1])) * barArea),
                background: alpha(p.line, 0.12),
                borderTop: `3px dashed ${alpha(p.line, 0.55)}`,
                borderBottom: `3px dashed ${alpha(p.line, 0.55)}`,
              }}
            />
          )}
          <div style={{ display: "flex", alignItems: "flex-end", gap, width: contentW, height: chartH }}>
            {splits.map((s, i) => {
              const miss = judged && (s.verdict === "fast" || s.verdict === "slow");
              const fill = s.role === "rest" || s.distanceM < MIN_JUDGED_M ? 0.32 : miss ? 0.5 : p.bar === WHITE ? 0.86 : 1;
              return (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    flexGrow: s.durationSec,
                    flexBasis: 0,
                    minWidth: 6,
                    height: chartH,
                  }}
                >
                  {miss && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 48,
                        height: 48,
                        marginBottom: 10,
                        borderRadius: 24,
                        background: p.chipBg,
                      }}
                    >
                      <Arrow up={s.verdict === "fast"} color={p.chipFg} />
                    </div>
                  )}
                  <div style={{ width: "100%", height: height(s.paceSec) * barArea, background: alpha(p.bar, fill), borderRadius: radius }} />
                </div>
              );
            })}
          </div>
        </div>

        {showLabels && (
          <div style={{ display: "flex", gap, width: contentW, marginTop: 14 }}>
            {splits.map((s, i) => {
              const show = repsOnly ? s.role === "work" : (contentW * s.durationSec) / totalSec >= 70;
              return (
                <div
                  key={i}
                  style={{
                    display: "flex",
                    justifyContent: "center",
                    flexGrow: s.durationSec,
                    flexBasis: 0,
                    minWidth: 6,
                    fontFamily: "Archivo Narrow",
                    fontWeight: 700,
                    fontSize: 28,
                    color: alpha(fg, s.role === "rest" ? 0.5 : 0.9),
                  }}
                >
                  {show && s.paceSec && s.distanceM >= MIN_JUDGED_M ? formatPace(s.paceSec) : ""}
                </div>
              );
            })}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 18, fontSize: 24, color: alpha(fg, 0.75) }}>
          <span>{band ? `Target ${formatPace(band[0])}–${formatPace(band[1])} /km` : `${n} ${n === 1 ? "split" : "splits"}`}</span>
          {fastest !== null && slowest !== null && (
            <span>{formatPace(fastest) === formatPace(slowest) ? `${formatPace(fastest)} /km` : `${formatPace(fastest)}–${formatPace(slowest)} /km`}</span>
          )}
        </div>

        {shown("stats") && (
          <div style={{ display: "flex", marginTop: 40, paddingTop: 36, borderTop: `2px solid ${alpha(fg, 0.22)}` }}>{stats}</div>
        )}
      </div>
    </div>
  );
}

export async function renderWorkoutCard(data: CardData, style: CardStyle = DEFAULT_CARD_STYLE): Promise<ImageResponse> {
  const [regular, semibold, extrabold, narrow] = await fonts;
  const { width, height } = CARD_FORMATS[style.format];
  return new ImageResponse(<Card d={data} style={style} />, {
    width,
    height,
    fonts: [
      { name: "Archivo", data: regular, weight: 400, style: "normal" },
      { name: "Archivo", data: semibold, weight: 600, style: "normal" },
      { name: "Archivo", data: extrabold, weight: 800, style: "normal" },
      { name: "Archivo Narrow", data: narrow, weight: 700, style: "normal" },
    ],
  });
}
