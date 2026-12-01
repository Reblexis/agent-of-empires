import type { SessionResponse, Workspace } from "./types";

/** What a row shows for a session. See docs/guides/session-priority.md, "The session state and its color". */
export type SessionSignal = NonNullable<SessionResponse["signal"]>;

/** Most pressing first: a multi-session row shows the earliest of its sessions' signals. */
const ORDER: SessionSignal[] = ["answer", "unset", "waiting", "info", "done"];

export interface RowSignal {
  signal: SessionSignal;
  /** Highest priority among the row's sessions carrying that signal. */
  priority: number;
}

export function workspaceSignal(ws: Workspace): RowSignal | null {
  return sessionsSignal(ws.sessions);
}

/** The most pressing signal among `sessions`: a row's own, or a parent's with its hidden subsessions. */
export function sessionsSignal(sessions: readonly SessionResponse[]): RowSignal | null {
  let best: RowSignal | null = null;
  for (const s of sessions) {
    if (!s.signal) continue;
    const priority = s.priority ?? 0;
    if (!best || ORDER.indexOf(s.signal) < ORDER.indexOf(best.signal)) best = { signal: s.signal, priority };
    else if (s.signal === best.signal) best.priority = Math.max(best.priority, priority);
  }
  return best;
}

/** Orange to bright red for an answer, dark to light green for information, by priority 1 to 10. */
export function signalColor({ signal, priority }: RowSignal): string {
  const t = (Math.min(10, Math.max(1, priority)) - 1) / 9;
  switch (signal) {
    case "answer":
      return `hsl(${Math.round(28 - 28 * t)} 100% ${Math.round(52 + 6 * t)}%)`;
    case "info":
      return `hsl(142 60% ${Math.round(26 + 46 * t)}%)`;
    case "waiting":
      // An answer held until its task is on: the answer's hue, dimmed.
      return "hsl(28 30% 42%)";
    case "unset":
      return "#facc15";
    case "done":
      return "var(--color-status-idle)";
  }
}

/** The number shows beside a red or green dot only. */
export function signalShowsPriority({ signal, priority }: RowSignal): boolean {
  return (signal === "answer" || signal === "info" || signal === "waiting") && priority > 0;
}

/** One word on where a task or a parent session stands: its most pressing kind and how many sessions are in it. */
export interface StandingSummary {
  kind: SessionSignal | "working" | "none";
  count: number;
  text: string;
}

const isLive = (s: SessionResponse) => s.archived_at == null && s.snoozed_until == null && s.trashed_at == null;
const isWorking = (s: SessionResponse) => s.status === "Running" || s.status === "Starting" || s.status === "Creating";

/** `1 needs you`, `1 waits`, `2 working`, `1 to read`, `1 unreported`, `done`, or nothing to say (docs/guides/session-tasks.md). */
export function standingSummary(sessions: readonly SessionResponse[]): StandingSummary {
  const live = sessions.filter(isLive);
  const count = (kind: SessionSignal) => live.filter((s) => s.signal === kind).length;
  const answer = count("answer");
  if (answer > 0) return { kind: "answer", count: answer, text: `${answer} ${answer === 1 ? "needs" : "need"} you` };
  const unset = count("unset");
  if (unset > 0) return { kind: "unset", count: unset, text: `${unset} unreported` };
  const waiting = count("waiting");
  if (waiting > 0) return { kind: "waiting", count: waiting, text: `${waiting} ${waiting === 1 ? "waits" : "wait"}` };
  const info = count("info");
  if (info > 0) return { kind: "info", count: info, text: `${info} to read` };
  const working = live.filter((s) => !s.signal && isWorking(s)).length;
  if (working > 0) return { kind: "working", count: working, text: `${working} working` };
  const done = count("done");
  if (done > 0) return { kind: "done", count: done, text: "done" };
  return { kind: "none", count: 0, text: "" };
}

/** The color of a card's edge and summary: its most pressing session's dot, green while only working. */
export function standingColor(sessions: readonly SessionResponse[]): string | null {
  const summary = standingSummary(sessions);
  if (summary.kind === "none") return null;
  if (summary.kind === "working") return "var(--color-status-running)";
  const signal = sessionsSignal(sessions.filter(isLive));
  return signal ? signalColor(signal) : null;
}
