import { Decoder, Stream } from "@garmin/fitsdk";
import { unzipSync } from "fflate";
import type { Lap } from "../training/compliance";
import type { Zone } from "../training/zones";

// Extracts laps, power and HR-zone time from an original activity file. Garmin delivers
// the file zipped; uploads from other sources may be raw .fit bytes.

export interface FitSummary {
  laps: Lap[];
  normalizedPowerW: number | null;
  avgPowerW: number | null;
  hrZoneSeconds: number[] | null;
  /** [epoch ms, bpm] per record, for laps rebuilt elsewhere (treadmill sessions) */
  hrSamples: [number, number][];
  /** Per-kilometre splits from the record stream, whatever the watch's laps were */
  kmSplits: Lap[];
}

function fitBytes(file: Uint8Array): Uint8Array {
  const isZip = file[0] === 0x50 && file[1] === 0x4b;
  if (!isZip) return file;
  const entries = unzipSync(file);
  const name = Object.keys(entries).find((n) => n.toLowerCase().endsWith(".fit"));
  if (!name) throw new Error("No .fit file inside the Garmin download");
  return entries[name];
}

type Mesg = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Longest gap between records that still counts as moving time; longer ones are pauses. */
const MAX_RECORD_GAP_SEC = 10;
/** A final partial split shorter than this is dropped. */
const MIN_LAST_SPLIT_M = 50;

/**
 * Splits every `every` metres from (epoch ms, cumulative metres, bpm) points, interpolating
 * the time at each boundary. A record gap over 10 s is a pause: only the usual record
 * interval of it counts as split time.
 */
export function distanceSplits(points: { t: number; d: number; hr: number | null }[], every = 1000): Lap[] {
  const splits: Lap[] = [];
  let sec = 0;
  let hrSec = 0;
  let hrSum = 0;
  let next = every;
  let usualDt = 1;
  const close = (distanceM: number) => {
    splits.push({ durationSec: Math.round(sec), distanceM: Math.round(distanceM), avgHr: hrSec > 0 ? Math.round(hrSum / hrSec) : null });
    sec = hrSec = hrSum = 0;
  };
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const gap = (p1.t - p0.t) / 1000;
    if (gap <= 0 || p1.d < p0.d) continue;
    let dt = gap > MAX_RECORD_GAP_SEC ? usualDt : gap;
    usualDt = dt;
    let d = p0.d;
    const add = (part: number) => {
      sec += part;
      if (p1.hr) {
        hrSec += part;
        hrSum += p1.hr * part;
      }
    };
    while (p1.d >= next && p1.d > d) {
      const part = (dt * (next - d)) / (p1.d - d);
      add(part);
      dt -= part;
      d = next;
      close(every);
      next += every;
    }
    add(dt);
  }
  const rest = (points.at(-1)?.d ?? 0) - (next - every);
  if (rest >= MIN_LAST_SPLIT_M && sec > 0) close(rest);
  return splits;
}

export function parseFit(file: Uint8Array, hrZones?: Zone[] | null): FitSummary {
  const decoder = new Decoder(Stream.fromByteArray(fitBytes(file)));
  const { messages } = decoder.read({ convertDateTimesToDates: true });
  const lapMesgs = (messages.lapMesgs ?? []) as Mesg[];
  const sessions = (messages.sessionMesgs ?? []) as Mesg[];
  const records = (messages.recordMesgs ?? []) as Mesg[];

  const laps: Lap[] = lapMesgs.map((l) => ({
    durationSec: Math.round(num(l.totalTimerTime) ?? num(l.totalElapsedTime) ?? 0),
    distanceM: Math.round(num(l.totalDistance) ?? 0),
    avgHr: num(l.avgHeartRate),
    avgPower: num(l.avgPower),
    intensity: typeof l.intensity === "string" ? l.intensity : null,
  }));

  const session = sessions[0] ?? {};
  let hrZoneSeconds: number[] | null = null;
  if (hrZones?.length && records.length > 1) {
    hrZoneSeconds = hrZones.map(() => 0);
    for (let i = 1; i < records.length; i++) {
      const hr = num(records[i].heartRate);
      const t1 = records[i].timestamp as Date | undefined;
      const t0 = records[i - 1].timestamp as Date | undefined;
      if (!hr || !t0 || !t1) continue;
      const dt = Math.min(10, (t1.getTime() - t0.getTime()) / 1000);
      if (dt <= 0) continue;
      let z = hrZones.findIndex((zone) => hr <= zone.high);
      if (z === -1) z = hrZones.length - 1;
      hrZoneSeconds[z] += dt;
    }
    hrZoneSeconds = hrZoneSeconds.map(Math.round);
  }

  const hrSamples: [number, number][] = [];
  for (const r of records) {
    const hr = num(r.heartRate);
    const t = r.timestamp as Date | undefined;
    if (hr && t) hrSamples.push([t.getTime(), hr]);
  }

  const points: { t: number; d: number; hr: number | null }[] = [];
  for (const r of records) {
    const d = num(r.distance);
    const t = r.timestamp as Date | undefined;
    if (d !== null && t) points.push({ t: t.getTime(), d, hr: num(r.heartRate) });
  }

  return {
    laps,
    kmSplits: distanceSplits(points),
    normalizedPowerW: num(session.normalizedPower),
    avgPowerW: num(session.avgPower),
    hrZoneSeconds,
    hrSamples,
  };
}
