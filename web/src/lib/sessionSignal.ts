import type { SessionResponse, Workspace } from "./types";

/** What a row shows for a session. See docs/guides/session-priority.md, "The session state and its color". */
export type SessionSignal = NonNullable<SessionResponse["signal"]>;

/** Most pressing first: a multi-session row shows the earliest of its sessions' signals. */
const ORDER: SessionSignal[] = ["answer", "unset", "info", "done"];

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
    case "unset":
      return "#facc15";
    case "done":
      return "var(--color-status-idle)";
  }
}

/** The number shows beside a red or green dot only. */
export function signalShowsPriority({ signal, priority }: RowSignal): boolean {
  return (signal === "answer" || signal === "info") && priority > 0;
}
