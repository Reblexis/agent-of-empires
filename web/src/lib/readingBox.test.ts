import { describe, expect, it } from "vitest";

import { readingBoxOf } from "./readingBox";

describe("the closing box of a reply", () => {
  it("is told from an ordinary quote by its first line", () => {
    const cases: [string, string | null][] = [
      ["▶ NEEDS YOU\nMerge it?", "answer"],
      ["● FOR YOU\nThe build is running.", "info"],
      ["✓ DONE, CLOSE ME\nShipped.", "done"],
      ["  ▶ Needs you", "answer"],
      ["He said: needs you to look", null],
      ["A quote\n▶ NEEDS YOU", null],
      ["", null],
    ];
    for (const [text, want] of cases) expect(readingBoxOf(text), JSON.stringify(text)).toBe(want);
  });
});
