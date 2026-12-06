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

/** One row of the minute log: his message (`you`), a reply, or an `aoe send` in or out. */
export interface LogRow {
  at: number;
  kind: "you" | "reply" | "in" | "out";
  /** The other session: where he typed (when not the visit's), the sender, or the target. */
  other: string | null;
  text: string;
}
/** A stretch with one session in front, or a gap with none. */
export interface Visit {
  session: string | null;
  gap: "unknown" | "no input" | null;
  start: number;
  end: number;
  own: number;
  rows: LogRow[];
  /** Replies and sends in other sessions during the visit. */
  elsewhere: (LogRow & { session: string })[];
}

const MIN_GAP_MS = 60_000;

const overlap = (a: number, b: number, spans: { start: number; end: number }[]) =>
  spans.reduce((n, s) => n + Math.max(0, Math.min(b, s.end) - Math.max(a, s.start)), 0);

/** The day as visits in order: each front span, and the gaps between them, labelled. */
export function visits(day: ReplayDay, end: number): Visit[] {
  const out: Visit[] = [];
  const unknown = day.unknown.map(([start, stop]) => ({ start, end: stop }));
  const gap = (a: number, b: number) => {
    if (b - a < MIN_GAP_MS) return;
    const label = overlap(a, b, unknown) * 2 > b - a ? "unknown" : "no input";
    out.push({ session: null, gap: label, start: a, end: b, own: 0, rows: [], elsewhere: [] });
  };
  let at = day.from;
  for (const f of [...day.front].sort((x, y) => x.start - y.start)) {
    gap(at, f.start);
    const own = overlap(
      f.start,
      f.end,
      day.touched.filter((t) => t.session === f.session),
    );
    out.push({ session: f.session, gap: null, start: f.start, end: f.end, own, rows: [], elsewhere: [] });
    at = Math.max(at, f.end);
  }
  gap(at, end);
  for (const e of day.events) {
    if (e.kind === "open") continue;
    const v = out.find((x) => x.start <= e.at && e.at < x.end) ?? (e.at >= at ? out[out.length - 1] : undefined);
    if (!v) continue;
    const text = e.text ?? "";
    const here = e.session === v.session;
    if (e.kind === "sent") v.rows.push({ at: e.at, kind: "you", other: here ? null : e.session, text });
    else if (e.kind === "reply" && here) v.rows.push({ at: e.at, kind: "reply", other: null, text });
    else if (e.kind === "from" && here) v.rows.push({ at: e.at, kind: "in", other: e.from ?? null, text });
    else if (e.kind === "from" && v.session && e.from === v.session)
      v.rows.push({ at: e.at, kind: "out", other: e.session, text });
    else
      v.elsewhere.push({
        at: e.at,
        kind: e.kind === "reply" ? "reply" : "in",
        other: e.from ?? null,
        text,
        session: e.session,
      });
  }
  return out;
}

/** Seconds each session was in front. */
export function clockSeconds(day: ReplayDay): Map<string, number> {
  const m = new Map<string, number>();
  for (const f of day.front) m.set(f.session, (m.get(f.session) ?? 0) + Math.round((f.end - f.start) / 1000));
  return m;
}

/** Replies per ten minutes, for the strip's lower marks. */
export function replyBins(day: ReplayDay): number[] {
  const bins = new Array<number>(144).fill(0);
  for (const e of day.events) {
    if (e.kind !== "reply") continue;
    const k = Math.floor((e.at - day.from) / 600_000);
    if (k >= 0 && k < 144) bins[k]! += 1;
  }
  return bins;
}
