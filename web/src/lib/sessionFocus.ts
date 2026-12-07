import type { SessionResponse } from "./types";

// docs/guides/session-focus.md: a hidden session keeps running; only the list leaves it out.

const isLive = (s: SessionResponse) => !s.archived_at && !s.trashed_at;
const isHiddenLive = (s: SessionResponse) => s.hidden_at != null && isLive(s);
const needsYou = (s: SessionResponse) => s.signal === "answer" || s.signal === "waiting";

/** Every session but the live hidden ones; archived and trashed rows keep their own sections. */
export function listedSessions(sessions: SessionResponse[]): SessionResponse[] {
  return sessions.filter((s) => !isHiddenLive(s));
}

/** The Hidden section's sessions, highest priority first. */
export function hiddenSessions(sessions: SessionResponse[]): SessionResponse[] {
  return sessions.filter(isHiddenLive).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

export function focusCount(sessions: SessionResponse[]): { active: number; hidden: number; hiddenNeedsYou: boolean } {
  const live = sessions.filter(isLive);
  const hidden = live.filter(isHiddenLive);
  return { active: live.length, hidden: hidden.length, hiddenNeedsYou: hidden.some(needsYou) };
}
