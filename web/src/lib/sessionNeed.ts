import type { SessionResponse, Workspace } from "./types";

/** Where a session stands for the user, in one word. See docs/guides/session-priority.md, "The need tag". */
export type SessionNeed = "needs-you" | "stuck" | "working" | "done";

/** Most pressing first: a multi-session row shows the earliest of its sessions' tags. */
const ORDER: SessionNeed[] = ["needs-you", "stuck", "working", "done"];

export const NEED_LABEL: Record<SessionNeed, string> = {
  "needs-you": "needs you",
  stuck: "stuck",
  working: "working",
  done: "done",
};

export function sessionNeed(s: SessionResponse): SessionNeed | null {
  if (s.archived_at != null || s.snoozed_until != null || s.trashed_at != null) return null;
  switch (s.status) {
    case "Waiting":
      return "needs-you";
    case "Error":
      return "stuck";
    case "Running":
    case "Starting":
    case "Creating":
      return "working";
    case "Idle":
      return (s.priority ?? 0) >= 4 ? "needs-you" : "done";
    default:
      return null;
  }
}

export function workspaceNeed(ws: Workspace): SessionNeed | null {
  let best: SessionNeed | null = null;
  for (const s of ws.sessions) {
    const need = sessionNeed(s);
    if (need && (best === null || ORDER.indexOf(need) < ORDER.indexOf(best))) best = need;
  }
  return best;
}
