/** What is written in each terminal's compose box. In memory: closing the box keeps it and a delivered send clears it. */
export const composeDrafts = new Map<string, string>();

/** Put words into a box before it opens: a key pressed without a connection, a message taken back. */
export function addToComposeDraft(draftKey: string, text: string) {
  composeDrafts.set(draftKey, (composeDrafts.get(draftKey) ?? "") + text);
}
