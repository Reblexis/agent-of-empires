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

const DRAFT = "aoe.forYouWrite";

export const loadWriteDraft = () => safeGetItem(DRAFT) ?? "";

export function saveWriteDraft(text: string) {
  if (text) safeSetItem(DRAFT, text);
  else safeRemoveItem(DRAFT);
}

export interface WriteTarget {
  id: string;
  title: string;
}

/** The session he talks to when none is open. */
export const assistantOf = <T extends WriteTarget>(sessions: readonly T[]): T | undefined =>
  sessions.find((s) => s.title === "Assistant");

/** Sessions he can write to, the Assistant first: every shown one, and the open one even when it is hidden. */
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
