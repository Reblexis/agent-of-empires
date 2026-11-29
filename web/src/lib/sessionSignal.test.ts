import { describe, expect, it } from "vitest";

import { signalColor, signalShowsPriority, workspaceSignal, type SessionSignal } from "./sessionSignal";
import type { SessionResponse, Workspace } from "./types";

const ws = (...sessions: Partial<SessionResponse>[]) => ({ sessions }) as unknown as Workspace;

describe("the session signal", () => {
  it("gives a row its most pressing signal with that signal's highest priority", () => {
    const cases: [Partial<SessionResponse>[], unknown][] = [
      [[{ signal: "done", priority: 0 }], { signal: "done", priority: 0 }],
      [
        [
          { signal: "info", priority: 9 },
          { signal: "answer", priority: 4 },
        ],
        { signal: "answer", priority: 4 },
      ],
      [
        [
          { signal: "answer", priority: 4 },
          { signal: "answer", priority: 7 },
        ],
        { signal: "answer", priority: 7 },
      ],
      [
        [{ signal: "done" }, { signal: "unset", priority: 3 }, { signal: "info", priority: 8 }],
        { signal: "unset", priority: 3 },
      ],
      [[{ signal: "done" }, { signal: "info", priority: 2 }], { signal: "info", priority: 2 }],
      // Running and stopped sessions carry no signal.
      [[{ signal: null }, {}], null],
    ];
    for (const [sessions, want] of cases)
      expect(workspaceSignal(ws(...sessions)), JSON.stringify(sessions)).toEqual(want);
  });

  it("runs orange to bright red for an answer and dark to light green for information", () => {
    const hsl = (signal: SessionSignal, priority: number) =>
      signalColor({ signal, priority })
        .match(/hsl\((\d+) \d+% (\d+)%\)/)!
        .slice(1)
        .map(Number);
    const [hueLow] = hsl("answer", 1);
    const [hueHigh] = hsl("answer", 10);
    expect(hueLow).toBeGreaterThan(20);
    expect(hueHigh).toBe(0);
    expect(hsl("answer", 5)[0]).toBeLessThan(hueLow!);
    const [, lightLow] = hsl("info", 1);
    const [, lightHigh] = hsl("info", 10);
    expect(lightHigh! - lightLow!).toBeGreaterThan(30);
    // Out-of-range priorities clamp instead of leaving the scale.
    expect(signalColor({ signal: "answer", priority: 0 })).toBe(signalColor({ signal: "answer", priority: 1 }));
    expect(signalColor({ signal: "unset", priority: 5 })).not.toBe(signalColor({ signal: "done", priority: 5 }));
  });

  it("shows the number beside a red or green dot only", () => {
    const cases: [SessionSignal, number, boolean][] = [
      ["answer", 7, true],
      ["info", 3, true],
      ["info", 0, false],
      ["done", 5, false],
      ["unset", 5, false],
    ];
    for (const [signal, priority, want] of cases) expect(signalShowsPriority({ signal, priority })).toBe(want);
  });
});
