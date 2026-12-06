// A day of his work replayed. Contract: docs/guides/activity-log.md, "Replay".
import { wallNow } from "./plannerTimeline";

export interface ReplayEvent {
  at: number;
  kind: "open" | "sent" | "from" | "reply";
  session: string;
  from?: string | null;
  text?: string;
}
export interface ReplaySpan {
  session: string;
  start: number;
  end: number;
}
export interface ReplayDay {
  from: number;
  first: number | null;
  sessions: Record<string, { title: string; task: number | null }>;
  events: ReplayEvent[];
  touched: ReplaySpan[];
  front: ReplaySpan[];
  totals: { session: string; task: number | null; seconds: number }[];
  unknown: [number, number][];
}

const wallMs = (at: number, timeZone: string) => Date.parse(`${wallNow(new Date(at), timeZone)}Z`);

/** The UTC bounds of a local day, `[from, to)`, daylight saving included. */
export function dayBounds(day: string, timeZone: string): { from: number; to: number } {
  const at = (date: string) => {
    const guess = Date.parse(`${date}T00:00:00Z`);
    let t = guess - (wallMs(guess, timeZone) - guess);
    t = guess - (wallMs(t, timeZone) - t);
    return t;
  };
  return { from: at(day), to: at(shiftDay(day, 1)) };
}

export function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

export const PALETTE = ["#fbbf24", "#2dd4bf", "#60a5fa", "#c084fc", "#fb7185", "#a3e635"];
export const OTHER = "#475569";

/** A color for each of the six sessions with the most touched time. */
export function sessionColors(day: ReplayDay): Map<string, string> {
  return new Map(day.totals.slice(0, PALETTE.length).map((t, i) => [t.session, PALETTE[i]!]));
}

export function spanAt(spans: ReplaySpan[], at: number): ReplaySpan | undefined {
  return spans.find((s) => s.start <= at && at < s.end);
}

export const BEFORE_MS = 15 * 60_000;
export const AFTER_MS = 5 * 60_000;

/** The events around the playhead: his own (`me`) or all; repeated opens of one session shown once. */
export function eventsAround(events: ReplayEvent[], at: number, all: boolean): ReplayEvent[] {
  const out: ReplayEvent[] = [];
  for (const e of events) {
    if (e.at < at - BEFORE_MS || e.at > at + AFTER_MS) continue;
    if (!all && e.kind !== "open" && e.kind !== "sent") continue;
    const last = out[out.length - 1];
    if (e.kind === "open" && last?.kind === "open" && last.session === e.session) continue;
    out.push(e);
  }
  return out;
}

export function clock(at: number, timeZone: string): string {
  return wallNow(new Date(at), timeZone).slice(11, 16);
}

export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
