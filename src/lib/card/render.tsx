import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { MIN_JUDGED_M, TOLERANCE_SEC, type Split, type SplitReport } from "@/lib/training/splits";
import { formatDuration, formatPace } from "@/lib/training/vdot";
import { formatMetric, METRIC_NAME, METRIC_UNIT, splitValue, type CardMetric } from "./metric";
import { CARD_FORMATS, DEFAULT_CARD_STYLE, type CardPart, type CardStyle } from "./style";

// The shareable workout card: split bars on an intensity-coloured background. Satori renders
// it, so styles are inline and every element with several children is a flex box.
// Two layouts: the lowkey "compact" one (Strava's landscape feed crop, square) and the
// "full" one with stats (portrait posts and stories).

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
  /** Average power, rides only */
  powerW: number | null;
  /** What the bars and split labels show (see card/metric.ts) */
  metric: CardMetric;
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
const LABEL_MAX_LAPS = 10;
/** Tallest a chart may be, as a share of its width, so bars never look stretched */
const MAX_CHART_RATIO = { full: 0.55, compact: 0.62 };
/** Shortest, so they never look squashed either */
const MIN_CHART_RATIO = 0.3;

function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function isLight(hex: string): boolean {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** A split too short to judge, or a recovery: drawn faint and without a label. */
function isStub(metric: CardMetric, s: Split): boolean {
  return s.role === "rest" || (metric === "hr" ? s.durationSec < 30 : s.distanceM < MIN_JUDGED_M);
}

/**
 * Bar height (0–1) from a split's value (speed, or heart rate), with a floor so small
 * differences still show. Takes the value, see splitValue.
 */
function heightScale(report: SplitReport, metric: CardMetric) {
  const values = report.splits
    .filter((s) => s.role === "work" && !isStub(metric, s))
    .map((s) => splitValue(metric, s))
    .filter((v): v is number => v !== null);
  if (report.band && report.paceChecked)
    values.push(1000 / (report.band[0] - TOLERANCE_SEC), 1000 / (report.band[1] + TOLERANCE_SEC));
  if (!values.length) return () => 0.6;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const floor = max > min ? min - (max - min) * 0.35 : min * 0.9;
  return (value: number | null) => {
    if (!value) return 0.08;
    const h = 0.22 + (0.78 * (value - floor)) / (max - floor);
    return Math.max(0.08, Math.min(1, h));
  };
}

/** "4:03–4:20 /km", "28.4–33.1 km/h": the spread of the work splits, slow to fast for speed. */
function workRange(d: CardData): string | null {
  const values = d.report.splits
    .filter((s) => s.role === "work" && !isStub(d.metric, s))
    .map((s) => ({ v: splitValue(d.metric, s), s }))
    .filter((x): x is { v: number; s: Split } => x.v !== null)
    .sort((a, b) => (d.metric === "speed" || d.metric === "hr" ? a.v - b.v : b.v - a.v));
  if (!values.length) return null;
  const lo = formatMetric(d.metric, values[0].s);
  const hi = formatMetric(d.metric, values[values.length - 1].s);
  return `${lo === hi ? lo : `${lo}–${hi}`} ${METRIC_UNIT[d.metric]}`;
}

/** Title size and the height its lines take (Archivo ExtraBold runs ~0.56 em a character). */
function titleMetrics(title: string, contentW: number, sizes: [number, number, number]) {
  const size = title.length > 34 ? sizes[2] : title.length > 20 ? sizes[1] : sizes[0];
  const lines = Math.max(1, Math.ceil((title.length * size * 0.56) / contentW));
  return { size, height: lines * Math.round(size * 1.05) };
}

function background(p: Palette, style: CardStyle) {
  return style.background === "flat"
    ? { backgroundColor: p.flat }
    : { backgroundImage: `linear-gradient(135deg, ${p.from} 0%, ${p.to} 100%)` };
}

function Arrow({ up, color, size }: { up: boolean; color: string; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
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

function Brand({ size = 30 }: { size?: number }) {
  const h = Math.round(size * 0.8);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, background: INK, color: WHITE, borderRadius: 12, padding: "10px 18px" }}>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: h }}>
        {[
          [ZONE[1], 0.4],
          [ZONE[2], 0.6],
          [ZONE[4], 0.9],
          [ZONE[5], 1],
        ].map(([c, f], i) => (
          <div key={i} style={{ width: 6, height: h * (f as number), background: c as string, borderRadius: 2 }} />
        ))}
      </div>
      <span style={{ fontSize: size, fontWeight: 800, letterSpacing: 1 }}>WRKOUT</span>
    </div>
  );
}

/** Splits shown with a pace label: the reps on interval sessions, else every lap if they fit. */
function labelPlan(report: SplitReport, hidden: boolean) {
  const repsOnly = report.splits.some((s) => s.role === "rest");
  const labelled = report.splits.filter((s) => !repsOnly || s.role === "work").length;
  return { repsOnly, show: !hidden && labelled <= LABEL_MAX_LAPS };
}

function Chart({
  d,
  p,
  style,
  width,
  height: chartH,
  inBarLabels,
}: {
  d: CardData;
  p: Palette;
  style: CardStyle;
  width: number;
  height: number;
  /** Lowkey cards print the pace inside the bars instead of under them */
  inBarLabels: boolean;
}) {
  const { report } = d;
  const splits = report.splits;
  const shown = (part: CardPart) => !style.hide.includes(part);
  const judged = shown("verdict");
  const height = heightScale(report, d.metric);
  const marker = inBarLabels ? 42 : 48;
  /** Room above the tallest bar for a miss marker */
  const barArea = chartH - marker - 16;
  const n = splits.length;
  const gap = n > 20 ? 6 : n > 12 ? 10 : 14;
  const radius = style.bars === "square" ? 0 : n > 20 ? 6 : 14;
  const totalSec = splits.reduce((s, x) => s + x.durationSec, 0) || 1;
  const labels = labelPlan(report, !inBarLabels || !shown("labels"));
  const band = shown("band") && report.band && report.paceChecked ? report.band : null;
  /** The band as judged, with the tolerance, so a bar inside it is a hit */
  const drawnBand = band ? [band[0] - TOLERANCE_SEC, band[1] + TOLERANCE_SEC] : null;
  const onBar = isLight(p.bar) ? alpha(INK, 0.6) : alpha(WHITE, 0.9);

  return (
    <div style={{ display: "flex", position: "relative", width, height: chartH }}>
      {drawnBand && (
        <div
          style={{
            position: "absolute",
            left: -16,
            right: -16,
            bottom: height(1000 / drawnBand[1]) * barArea,
            height: Math.max(6, (height(1000 / drawnBand[0]) - height(1000 / drawnBand[1])) * barArea),
            background: alpha(p.line, 0.12),
            borderTop: `3px dashed ${alpha(p.line, 0.55)}`,
            borderBottom: `3px dashed ${alpha(p.line, 0.55)}`,
          }}
        />
      )}
      <div style={{ display: "flex", alignItems: "flex-end", gap, width, height: chartH }}>
        {splits.map((s, i) => {
          const miss = judged && (s.verdict === "fast" || s.verdict === "slow");
          const stub = isStub(d.metric, s);
          const fill = stub ? 0.32 : miss ? 0.5 : p.bar === WHITE ? 0.86 : 1;
          const value = formatMetric(d.metric, s);
          const barH = height(splitValue(d.metric, s)) * barArea;
          const barW = (width * s.durationSec) / totalSec;
          /** Archivo Narrow digits run ~0.5 em, so "4:03" needs about 2.2 em plus a little air */
          const labelSize = Math.min(28, Math.floor((barW - 8) / 2.3));
          const label = labels.show && !stub && value && barH >= 56 && labelSize >= 18 ? value : null;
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
                    width: marker,
                    height: marker,
                    marginBottom: 10,
                    borderRadius: marker / 2,
                    background: p.chipBg,
                  }}
                >
                  <Arrow up={s.verdict === "fast"} color={p.chipFg} size={Math.round(marker * 0.58)} />
                </div>
              )}
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                  width: "100%",
                  height: barH,
                  paddingBottom: label ? 14 : 0,
                  background: alpha(p.bar, fill),
                  borderRadius: radius,
                  fontFamily: "Archivo Narrow",
                  fontWeight: 700,
                  fontSize: labelSize,
                  color: onBar,
                }}
              >
                {label}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The lowkey card, sized for Strava's feed: a panel inset from the sides that runs off the
 * bottom edge, the title and one line of context, the pace printed inside the bars.
 */
function CompactCard({ d, style }: { d: CardData; style: CardStyle }) {
  const p = palette(style.theme, d.level);
  const { fg } = p;
  const { width, height: cardH } = CARD_FORMATS[style.format];
  const shown = (part: CardPart) => !style.hide.includes(part);
  const showHeader = shown("brand") || shown("date");
  const inset = Math.round(width * 0.07);
  const panelPad = 48;
  const contentW = width - 2 * PAD - 2 * inset - 2 * panelPad;
  const title = style.title || d.title;
  const t = titleMetrics(title, contentW, [64, 56, 48]);
  const context = [shown("subtitle") ? d.subtitle : null, shown("verdict") ? d.verdict : null].filter(Boolean).join(" · ");
  const stats = shown("stats")
    ? [
        d.distanceM ? `${(d.distanceM / 1000).toFixed(2)} km` : null,
        formatDuration(d.activeSec),
        d.paceSec ? `${formatMetric(d.metric, { paceSec: d.paceSec, avgHr: null })} ${METRIC_UNIT[d.metric]}` : null,
        d.powerW ? `${d.powerW} W` : null,
        d.avgHr && shown("hr") ? `${d.avgHr} bpm` : null,
      ].filter(Boolean)
    : [];
  const bottomGap = 44;
  const available =
    cardH -
    PAD -
    (showHeader ? 64 + 32 : 0) -
    panelPad -
    t.height -
    (context ? 12 + 38 : 0) -
    (stats.length ? 10 + 36 : 0) -
    32 -
    bottomGap;
  const chartH = Math.round(clamp(available, MIN_CHART_RATIO * contentW, MAX_CHART_RATIO.compact * contentW));
  // Past a comfortable gap above the bars, half of the spare room moves above the title.
  const topExtra = Math.max(0, Math.round((available - chartH - 120) / 2));

  return (
    <div
      style={{
        width,
        height: cardH,
        display: "flex",
        flexDirection: "column",
        padding: `${PAD}px ${PAD}px 0`,
        ...background(p, style),
        color: fg,
        fontFamily: "Archivo",
      }}
    >
      {showHeader && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 64, marginBottom: 32 }}>
          {shown("brand") ? <Brand size={28} /> : <div />}
          {shown("date") && <span style={{ fontSize: 28, fontWeight: 600, color: alpha(fg, 0.85) }}>{d.date}</span>}
        </div>
      )}
      <div
        style={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          margin: `0 ${inset}px`,
          padding: `${panelPad + topExtra}px ${panelPad}px 0`,
          borderRadius: "40px 40px 0 0",
          background: p.panel,
          borderTop: `2px solid ${p.panelBorder}`,
          borderLeft: `2px solid ${p.panelBorder}`,
          borderRight: `2px solid ${p.panelBorder}`,
          boxShadow: p.shadow,
        }}
      >
        <span style={{ fontSize: t.size, fontWeight: 800, lineHeight: 1.05, letterSpacing: -0.5 }}>{title}</span>
        {context && <span style={{ fontSize: 30, marginTop: 12, lineHeight: 1.25, color: alpha(fg, 0.78) }}>{context}</span>}
        {stats.length > 0 && (
          <div style={{ display: "flex", gap: 28, fontSize: 28, fontWeight: 600, marginTop: 10, color: alpha(fg, 0.85) }}>
            {stats.map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
        )}
        <div style={{ flexGrow: 1, minHeight: 32 }} />
        <Chart d={d} p={p} style={style} width={contentW} height={chartH} inBarLabels />
        <div style={{ height: bottomGap, flexShrink: 0 }} />
      </div>
    </div>
  );
}

/** The full card for posts and stories: big title, verdict chip, labelled splits, stats. */
function FullCard({ d, style }: { d: CardData; style: CardStyle }) {
  const p = palette(style.theme, d.level);
  const { fg } = p;
  const { width, height: cardH } = CARD_FORMATS[style.format];
  const shown = (part: CardPart) => !style.hide.includes(part);
  const showHeader = shown("brand") || shown("date");
  const panelPad = 60;
  const contentW = width - 2 * PAD - 2 * panelPad;
  const title = style.title || d.title;
  const t = titleMetrics(title, contentW, [80, 66, 56]);
  const { report } = d;
  const splits = report.splits;
  const labels = labelPlan(report, !shown("labels"));
  const band = shown("band") && report.band && report.paceChecked ? report.band : null;
  const totalSec = splits.reduce((s, x) => s + x.durationSec, 0) || 1;
  const gap = splits.length > 20 ? 6 : splits.length > 12 ? 10 : 14;
  const range = workRange(d);
  const average = d.paceSec ? formatMetric(d.metric, { paceSec: d.paceSec, avgHr: null }) : null;
  const stats = [
    d.distanceM ? <Stat key="d" value={(d.distanceM / 1000).toFixed(2)} unit="km" label="Distance" fg={fg} /> : null,
    <Stat key="t" value={formatDuration(d.activeSec)} label="Time" fg={fg} />,
    average ? <Stat key="p" value={average} unit={METRIC_UNIT[d.metric]} label={METRIC_NAME[d.metric]} fg={fg} /> : null,
    d.powerW ? <Stat key="w" value={String(d.powerW)} unit="W" label="Power" fg={fg} /> : null,
    d.avgHr && shown("hr") ? <Stat key="h" value={String(d.avgHr)} unit="bpm" label="Heart rate" fg={fg} /> : null,
  ]
    .filter(Boolean)
    // Four fit across the card; a ride with power drops the heart rate.
    .slice(0, 4);

  const others =
    t.height +
    (shown("subtitle") ? 52 : 0) +
    (shown("verdict") && d.verdict ? 88 : 0) +
    (labels.show ? 48 : 0) +
    46 +
    (shown("stats") ? 176 : 0);
  const available = cardH - 2 * PAD - (showHeader ? 94 : 0) - 2 * panelPad - others - 40;
  const chartH = Math.round(clamp(available, MIN_CHART_RATIO * contentW, MAX_CHART_RATIO.full * contentW));
  // A tall card with room to spare floats the panel in the middle rather than padding it out.
  const float = available - chartH > 160;

  return (
    <div
      style={{
        width,
        height: cardH,
        display: "flex",
        flexDirection: "column",
        padding: PAD,
        ...background(p, style),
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
      <div style={{ flexGrow: 1, display: "flex", flexDirection: "column", justifyContent: "center" }}>
        <div
          style={{
            ...(float ? {} : { flexGrow: 1 }),
            display: "flex",
            flexDirection: "column",
            padding: panelPad,
            borderRadius: 48,
            background: p.panel,
            border: `2px solid ${p.panelBorder}`,
            boxShadow: p.shadow,
          }}
        >
          <span style={{ fontSize: t.size, fontWeight: 800, lineHeight: 1.05, letterSpacing: -1 }}>{title}</span>
          {shown("subtitle") && <span style={{ fontSize: 38, marginTop: 14, color: alpha(fg, 0.78) }}>{d.subtitle}</span>}
          {shown("verdict") && d.verdict && (
            <div style={{ display: "flex", marginTop: 28 }}>
              <span style={{ fontSize: 30, fontWeight: 600, background: p.chipBg, color: p.chipFg, borderRadius: 999, padding: "12px 26px" }}>
                {d.verdict}
              </span>
            </div>
          )}

          <div style={float ? { height: 40 } : { flexGrow: 1, minHeight: 40 }} />
          <Chart d={d} p={p} style={style} width={contentW} height={chartH} inBarLabels={false} />

          {labels.show && (
            <div style={{ display: "flex", gap, width: contentW, marginTop: 14 }}>
              {splits.map((s, i) => {
                const show = labels.repsOnly ? s.role === "work" : (contentW * s.durationSec) / totalSec >= 70;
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
                    {show && (d.metric === "hr" ? s.durationSec >= 30 : s.distanceM >= MIN_JUDGED_M) ? (formatMetric(d.metric, s) ?? "") : ""}
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", marginTop: 18, fontSize: 24, color: alpha(fg, 0.75) }}>
            <span>
              {band ? `Target ${formatPace(band[0])}–${formatPace(band[1])} /km` : `${splits.length} ${splits.length === 1 ? "split" : "splits"}`}
            </span>
            {range && <span>{range}</span>}
          </div>

          {shown("stats") && (
            <div style={{ display: "flex", marginTop: 40, paddingTop: 36, borderTop: `2px solid ${alpha(fg, 0.22)}` }}>{stats}</div>
          )}
        </div>
      </div>
    </div>
  );
}

export async function renderWorkoutCard(data: CardData, style: CardStyle = DEFAULT_CARD_STYLE): Promise<ImageResponse> {
  const [regular, semibold, extrabold, narrow] = await fonts;
  const format = CARD_FORMATS[style.format];
  const card = format.layout === "compact" ? <CompactCard d={data} style={style} /> : <FullCard d={data} style={style} />;
  return new ImageResponse(card, {
    width: format.width,
    height: format.height,
    fonts: [
      { name: "Archivo", data: regular, weight: 400, style: "normal" },
      { name: "Archivo", data: semibold, weight: 600, style: "normal" },
      { name: "Archivo", data: extrabold, weight: 800, style: "normal" },
      { name: "Archivo Narrow", data: narrow, weight: 700, style: "normal" },
    ],
  });
}
