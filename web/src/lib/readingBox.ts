/** The closing box of a reply (the global prompt's "End every reply with one box"), by its first line. */
export type ReadingBox = "answer" | "info" | "done";

const MARKS: [RegExp, ReadingBox][] = [
  [/^\W*NEEDS YOU\b/i, "answer"],
  [/^\W*FOR YOU\b/i, "info"],
  [/^\W*DONE\b/i, "done"],
];

/** Which box a blockquote is, from its text; null for an ordinary quote. */
export function readingBoxOf(text: string): ReadingBox | null {
  const first = text.trimStart().split("\n", 1)[0] ?? "";
  for (const [mark, box] of MARKS) if (mark.test(first)) return box;
  return null;
}
