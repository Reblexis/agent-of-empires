import { safeGetItem, safeRemoveItem, safeSetItem } from "./safeStorage";

/** Messages written in For you without a card (docs/guides/session-for-you.md, "Writing without a card"). */

/** One the server has; `answered` is the time its open answer card was posted. */
export interface ForYouMessage {
  id: string;
  session_id: string;
  n: number;
  text: string;
  sent_at: string;
  stage: "queued" | "sent" | "received" | "unknown";
  answered: string | null;
}

/** One this browser sent and the server has not confirmed. */
export interface OutboxMessage {
  id: string;
  session_id: string;
  text: string;
  sent_at: string;
  /** `queued`: the server took it and the next refresh shows it. */
  state: "sending" | "queued" | "failed" | "unknown";
  why?: string;
}

const OUTBOX = "aoe.forYouOutbox";
const DRAFT = "aoe.forYouWrite.";
const TO = "aoe.forYouTo";

export function loadOutbox(): OutboxMessage[] {
  try {
    const rows: unknown = JSON.parse(safeGetItem(OUTBOX) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows
      .filter(
        (r: OutboxMessage) =>
          typeof r?.id === "string" && typeof r.session_id === "string" && typeof r.text === "string",
      )
      .map((r: OutboxMessage) => ({ ...r, state: r.state === "failed" ? "failed" : "unknown" }));
  } catch {
    return [];
  }
}

export function saveOutbox(rows: OutboxMessage[]) {
  if (rows.length) safeSetItem(OUTBOX, JSON.stringify(rows));
  else safeRemoveItem(OUTBOX);
}

export const loadWriteDraft = (sessionId: string) => safeGetItem(DRAFT + sessionId) ?? "";

export function saveWriteDraft(sessionId: string, text: string) {
  if (text) safeSetItem(DRAFT + sessionId, text);
  else safeRemoveItem(DRAFT + sessionId);
}

export interface WriteTarget {
  id: string;
  title: string;
}

/** The session he talks to when he has not picked another. */
export const assistantOf = <T extends WriteTarget>(sessions: readonly T[]): T | undefined =>
  sessions.find((s) => s.title === "Assistant");

/** Who the desktop box writes to: his pick while that session exists, else the Assistant, else the open session. */
export function writeTarget(sessions: readonly WriteTarget[], openId: string | null): string | null {
  const picked = safeGetItem(TO);
  if (picked && sessions.some((s) => s.id === picked)) return picked;
  return assistantOf(sessions)?.id ?? openId;
}

export const saveWriteTarget = (id: string) => safeSetItem(TO, id);

/** Sessions the box can write to, the Assistant first: every shown one, and the open one even when it is hidden. */
export function writeTargets(
  sessions: readonly {
    id: string;
    title?: string;
    profile: string;
    archived_at?: string | null;
    trashed_at?: string | null;
    hidden_at?: string | null;
  }[],
  profile: string | undefined,
  openId: string | null,
): WriteTarget[] {
  const targets = sessions
    .filter(
      (s) =>
        s.title &&
        (!profile || s.profile === profile) &&
        (s.id === openId || !(s.archived_at || s.trashed_at || s.hidden_at)),
    )
    .map((s) => ({ id: s.id, title: s.title! }));
  const assistant = assistantOf(targets);
  return targets.sort((a, b) => Number(b === assistant) - Number(a === assistant));
}
