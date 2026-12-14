import { describe, expect, it } from "vitest";

import { sidebarOpenAtStart } from "./phoneLanding";

// Viktor, 6 Dec 2026: "i see inbox first on phone". A phone with no session open lands on the session list.
describe("where aoe opens", () => {
  it("a phone with no session open shows the session list; one opening a session shows the session", () => {
    const cases: [number, string, boolean][] = [
      [390, "/", true],
      [390, "/session/abc", false],
      [390, "/session/abc/diff", false],
      [659, "/session/abc", false],
      [660, "/session/abc", true],
      [1280, "/", true],
      [1280, "/session/abc", true],
    ];
    for (const [width, path, open] of cases) expect(sidebarOpenAtStart(width, path), `${width} ${path}`).toBe(open);
  });
});
