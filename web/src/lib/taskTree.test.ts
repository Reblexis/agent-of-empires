import { describe, expect, it } from "vitest";

import type { PlannerSnapshot, PlannerTask } from "./plannerTimeline";
import { buildTaskTree, formatMinutes, taskClock, type TaskNode } from "./taskTree";
import type { SessionResponse } from "./types";

const t = (number: number, over: Partial<PlannerTask> & { status?: string } = {}) =>
  ({
    id: `id-${number}`,
    number,
    title: `task ${number}`,
    startDate: null,
    dueDate: null,
    priority: null,
    status: "open",
    ...over,
  }) as PlannerTask;
const s = (id: string, over: Partial<SessionResponse> = {}) =>
  ({ id, title: id, status: "Idle", created_at: "2026-12-06T22:00:00Z", ...over }) as SessionResponse;
const snap = (tasks: PlannerTask[], linked: PlannerTask[] = []): Pick<PlannerSnapshot, "tasks" | "linked"> => ({
  tasks,
  linked,
});
const numbers = (nodes: TaskNode[]): unknown[] => nodes.map((n) => [n.task.number, n.depth, numbers(n.parts)]);

describe("the task tree (docs/guides/session-tasks.md)", () => {
  // Viktor, 6 Dec 2026: "if they have subtassk it should be expandable to them", "subtassks to any level".
  it("a task with subtasks expands to them, to any depth", () => {
    const tree = buildTaskTree(
      snap(
        [t(1), t(2, { parent: 1 }), t(3, { parent: 2 }), t(4, { parent: 3 }), t(9, { parent: 77 })],
        // A done part reaches the tree only through `linked`.
        [t(5, { parent: 1, status: "done" })],
      ),
      [],
    );
    expect(numbers(tree.roots)).toEqual([
      [
        1,
        0,
        [
          [2, 1, [[3, 2, [[4, 3, []]]]]],
          [5, 1, []],
        ],
      ],
      // Its parent is not in the snapshot: a root.
      [9, 0, []],
    ]);
    expect(tree.byNumber.get(4)!.depth).toBe(3);
  });

  it("tasks whose parents form a circle are roots, each once", () => {
    const tree = buildTaskTree(snap([t(1, { parent: 2 }), t(2, { parent: 1 }), t(3, { parent: 3 })]), []);
    expect(numbers(tree.roots)).toEqual([
      [1, 0, []],
      [2, 0, []],
      [3, 0, []],
    ]);
  });

  it("percent is 100 when done, else the planner's, else the mean of the parts, else none", () => {
    const tree = buildTaskTree(
      snap(
        [
          t(1),
          t(2, { parent: 1, progress: 45 }),
          t(3, { parent: 1 }),
          t(4, { parent: 1 }),
          t(6, { parent: 4, progress: 50 }),
          t(7, { parent: 4, progress: 100 }),
          t(8, { progress: 30 }),
          t(10, { parent: 8, progress: 90 }),
          t(11),
        ],
        [t(5, { parent: 1, status: "done" })],
      ),
      [],
    );
    const cases: [number, number | null][] = [
      // (45 + 0 + 75 + 100) / 4
      [1, 55],
      [3, null],
      [4, 75],
      [5, 100],
      // Its own figure wins over its parts.
      [8, 30],
      [11, null],
    ];
    for (const [number, percent] of cases) expect(tree.byNumber.get(number)!.percent, `#${number}`).toBe(percent);
    expect(tree.byNumber.get(1)!.partsDone).toBe(1);
  });

  // Viktor, 6 Dec 2026: "more clear what exactly is running right now.. from the tasks and subtassk".
  it("working counts the Running sessions on a task and inside it; here is the open session's task", () => {
    const sessions = [
      s("main", { task: 1, created_at: "2026-12-06T22:30:00Z" }),
      s("older-sub", { task: 1, parent_session_id: "main", created_at: "2026-12-06T22:10:00Z" }),
      s("a", { task: 2, status: "Running" }),
      s("a-child", { parent_session_id: "a", status: "Running" }),
      s("b", { task: 3, status: "Running" }),
      s("gone", { task: 3, status: "Running", archived_at: "2026-12-06T22:40:00Z" }),
    ];
    const tree = buildTaskTree(snap([t(1), t(2, { parent: 1 }), t(3, { parent: 2 }), t(4, { parent: 1 })]), sessions, {
      openSessionId: "a-child",
    });
    const cases: [number, number, boolean, boolean, string | null][] = [
      // number, working, here, hereInside, main session
      [1, 3, false, true, "main"],
      [2, 3, true, true, "a"],
      [3, 1, false, false, "b"],
      [4, 0, false, false, null],
    ];
    for (const [number, working, here, hereInside, main] of cases) {
      const node = tree.byNumber.get(number)!;
      expect([node.working, node.here, node.hereInside, node.main?.id ?? null], `#${number}`).toEqual([
        working,
        here,
        hereInside,
        main,
      ]);
    }
  });

  // Viktor, 6 Dec 2026: "measuring properly the clock time and my time".
  it("own time is the evening log's figure, else today's touched time in its sessions and parts", () => {
    const sessions = [s("m", { task: 1 }), s("a", { task: 2 }), s("b", { task: 3 }), s("c", { task: 4 })];
    const tasks = [t(1), t(2, { parent: 1 }), t(3, { parent: 1, ownMinutes: 20 }), t(4, { parent: 3 }), t(5)];
    const touched = new Map([
      ["m", 1410],
      ["a", 150],
      ["b", 999],
      ["c", 60],
    ]);
    const tree = buildTaskTree(snap(tasks), sessions, { ownSeconds: touched });
    const cases: [number, number | null][] = [
      // 1410 + 150 + the evening log's 20 minutes for #3 and what is inside it
      [1, 2760],
      [2, 150],
      [3, 1200],
      [4, 60],
      [5, 0],
    ];
    for (const [number, seconds] of cases) expect(tree.byNumber.get(number)!.ownSeconds, `#${number}`).toBe(seconds);
    // Without the replay only the planner's figures are known.
    const bare = buildTaskTree(snap(tasks), sessions);
    expect([1, 3, 5].map((n) => bare.byNumber.get(n)!.ownSeconds)).toEqual([null, 1200, null]);
  });
});

describe("time in and time left", () => {
  // Viktor, 6 Dec 2026: "and how long.. and how long is left".
  it("come from the timed window and the start, in the planner's zone", () => {
    const now = "2026-12-06T15:15:00";
    const zone = "America/Los_Angeles";
    const cases: [Partial<PlannerTask> & { status?: string }, number | null, number | null, number | null][] = [
      // window, minutes in, minutes left, share of the window gone
      [{ startDate: "2026-12-06T14:45", dueDate: "2026-12-06T16:15" }, 30, 60, 1 / 3],
      // Taken on late: time in runs from then (23:00 UTC is 15:00 there), the share from the window.
      [
        { startDate: "2026-12-06T14:45", dueDate: "2026-12-06T16:15", startedAt: "2026-12-06T23:00:00.000Z" },
        15,
        60,
        1 / 3,
      ],
      // Not begun yet.
      [{ startDate: "2026-12-06T18:10", dueDate: "2026-12-06T18:50" }, null, 215, null],
      // A date-only window is not timed.
      [{ startDate: "2026-12-06", dueDate: "2026-12-07" }, null, null, null],
      // A timed start with a date-only end: time in only.
      [{ startDate: "2026-12-06T08:00", dueDate: "2026-12-06" }, 435, null, null],
      // Over its window: nothing left.
      [{ startDate: "2026-12-06T13:00", dueDate: "2026-12-06T14:30" }, 135, 0, 1],
      [{ startDate: "2026-12-06T14:45", dueDate: "2026-12-06T16:15", status: "done" }, null, null, null],
    ];
    for (const [over, minutesIn, minutesLeft, share] of cases) {
      const clock = taskClock(t(1, over), now, zone);
      expect([clock.minutesIn, clock.minutesLeft], JSON.stringify(over)).toEqual([minutesIn, minutesLeft]);
      if (share == null) expect(clock.share, JSON.stringify(over)).toBeNull();
      else expect(clock.share, JSON.stringify(over)).toBeCloseTo(share);
    }
  });

  it("reads as hours and minutes", () => {
    const cases: [number, string][] = [
      [0, "0m"],
      [30, "30m"],
      [60, "1h 00m"],
      [195, "3h 15m"],
      [1035.4, "17h 15m"],
    ];
    for (const [minutes, text] of cases) expect(formatMinutes(minutes), String(minutes)).toBe(text);
  });
});
