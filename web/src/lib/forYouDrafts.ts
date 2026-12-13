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

/** Scan browser storage once, only returning drafts for this profile's sessions. */
export function forYouDrafts(owners: ReadonlySet<string>) {
  const found: (ForYouDraft & { owner: string })[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const owner = key.slice(PREFIX.length, key.indexOf(".", PREFIX.length));
      if (!owners.has(owner)) continue;
      const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as ForYouDraft).text === "string" &&
        typeof (parsed as ForYouDraft).item?.posted_at === "string" &&
        typeof (parsed as ForYouDraft).item?.line === "string"
      )
        found.push({ ...(parsed as ForYouDraft), owner });
    }
  } catch {
    return [];
  }
  return found.sort((a, b) => a.item.posted_at.localeCompare(b.item.posted_at));
}
