import { describe, expect, it } from "vitest";
import { focusCount, listedSessions, hiddenSessions } from "../sessionFocus";
import type { SessionResponse } from "../types";

const s = (id: string, extra: Partial<SessionResponse> = {}) => ({ id, ...extra }) as SessionResponse;
const NOW = "2026-12-06T23:00:00Z";

// docs/guides/session-focus.md
describe("session focus", () => {
  it("counts every live session as active, hidden ones included, and only live hidden ones as hidden", () => {
    const all = [
      s("a"),
      s("b", { hidden_at: NOW }),
      s("c", { hidden_at: NOW, archived_at: NOW }),
      s("d", { trashed_at: NOW }),
      s("e", { snoozed_until: NOW }),
    ];
    expect(focusCount(all)).toEqual({ active: 3, hidden: 1, hiddenNeedsYou: false });
  });

  it("a hidden session that needs your answer stays hidden and turns the count red", () => {
    const cases: [Partial<SessionResponse>, boolean][] = [
      [{ signal: "answer" }, true],
      [{ signal: "waiting" }, true],
      [{ signal: "info" }, false],
      [{ signal: "done" }, false],
      [{ signal: null }, false],
    ];
    for (const [extra, red] of cases) {
      const all = [s("x", { hidden_at: NOW, ...extra })];
      expect(focusCount(all).hiddenNeedsYou, JSON.stringify(extra)).toBe(red);
      expect(listedSessions(all)).toEqual([]);
    }
  });

  it("lists sessions in focus and puts live hidden ones, highest priority first, in the Hidden section", () => {
    const all = [
      s("focus"),
      s("low", { hidden_at: NOW, priority: 2 }),
      s("high", { hidden_at: NOW, priority: 8 }),
      s("gone", { hidden_at: NOW, trashed_at: NOW }),
    ];
    expect(listedSessions(all).map((x) => x.id)).toEqual(["focus", "gone"]);
    expect(hiddenSessions(all).map((x) => x.id)).toEqual(["high", "low"]);
  });
});
