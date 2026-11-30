import { describe, expect, it } from "vitest";

import { SHRINK_OVER_BYTES, shrinkImage, shrinkScale } from "./shrinkImage";

describe("shrinking a picture before upload", () => {
  it("scales the longer side down to 2400 px and never up", () => {
    const cases: [number, number, number][] = [
      [4800, 3600, 0.5],
      [3000, 6000, 0.4],
      [2400, 1000, 1],
      [800, 600, 1],
    ];
    for (const [w, h, want] of cases) expect(shrinkScale(w, h), `${w}x${h}`).toBe(want);
  });

  it("leaves a small picture untouched and stays under the server's 5 MB", async () => {
    const small = new File(["x"], "a.png", { type: "image/png" });
    expect(await shrinkImage(small)).toBe(small);
    expect(SHRINK_OVER_BYTES).toBeLessThan(5 * 1024 * 1024);
  });
});
