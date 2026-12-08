import type { ForYouItem } from "./api";
import { safeRemoveItem, safeSetItem } from "./safeStorage";

/** An answer being typed into a For you item, kept with the item it answers so it
 *  outlives a reload and the item itself (docs/guides/session-for-you.md, "Answering"). */
export interface ForYouDraft {
  text: string;
  item: ForYouItem;
}

const PREFIX = "aoe.forYouDraft.";

function keyOf(sessionId: string, postedAt: string): string {
  return `${PREFIX}${sessionId}.${postedAt}`;
}

/** Save what is typed so far; empty text removes the draft. */
export function saveForYouDraft(sessionId: string, item: ForYouItem, text: string): void {
  if (text === "") safeRemoveItem(keyOf(sessionId, item.posted_at));
  else safeSetItem(keyOf(sessionId, item.posted_at), JSON.stringify({ text, item } satisfies ForYouDraft));
}

export function clearForYouDraft(sessionId: string, postedAt: string): void {
  safeRemoveItem(keyOf(sessionId, postedAt));
}

/** The session's saved drafts, oldest item first. */
export function forYouDrafts(sessionId: string): ForYouDraft[] {
  const found: ForYouDraft[] = [];
  try {
    const prefix = `${PREFIX}${sessionId}.`;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as ForYouDraft).text === "string" &&
        typeof (parsed as ForYouDraft).item?.posted_at === "string" &&
        typeof (parsed as ForYouDraft).item?.line === "string"
      )
        found.push(parsed as ForYouDraft);
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => a.item.posted_at.localeCompare(b.item.posted_at));
}
