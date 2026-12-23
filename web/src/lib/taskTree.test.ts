import { describe, expect, it } from "vitest";

import type { PlannerSnapshot, PlannerTask } from "./plannerTimeline";
import {
  buildTaskTree,
  formatMinutes,
  orderParts,
  orphans,
  rowFacts,
  taskClock,
  timelineSections,
  type RowFacts,
  type TaskNode,
} from "./taskTree";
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

  // Viktor, 6 Dec 2026: "also make sure ot show the completino per task in timleine".
  it("percent is 100 when done, else the planner's, else the mean of the parts, else 0", () => {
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
    const cases: [number, number][] = [
      // (45 + 0 + 75 + 100) / 4
      [1, 55],
      [3, 0],
      [4, 75],
      [5, 100],
      // Its own figure wins over its parts.
      [8, 30],
      [11, 0],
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

describe("the Timeline's rows (docs/guides/web-dashboard.md)", () => {
  const now = "2026-12-06T15:28:00";
  const zone = "America/Los_Angeles";
  const block = { startDate: "2026-12-06T14:45", dueDate: "2026-12-06T16:15" };
  const tasks = [
    t(2295, { ...block, parent: 2037 }),
    t(1985, { parent: 2295, startDate: "2026-12-07", dueDate: "2026-12-13", progress: 45 }),
    t(2296, { parent: 2295 }),
    // A part given its own time inside its parent's window.
    t(2334, { parent: 2295, startDate: "2026-12-06T15:00", dueDate: "2026-12-06T15:45" }),
    t(1974, { startDate: "2026-12-06T13:00", dueDate: "2026-12-06T18:30" }),
    t(2091, { startDate: "2026-12-05T11:50", dueDate: "2026-12-07T08:30", progress: 66 }),
    t(2294, { startDate: "2026-12-06T16:30", dueDate: "2026-12-06T18:00", parent: 2053 }),
    t(2053, { startDate: "2026-11-30", dueDate: "2026-12-06", progress: 19 }),
    t(2232, { startDate: "2026-12-06T08:00", dueDate: "2026-12-06", status: "missed" }),
  ];
  const linked = [t(2037, { status: "done" }), t(2332, { parent: 2295, status: "done" })];
  const sessions = [
    s("block", { task: 2295 }),
    s("replay", { task: 1985, status: "Running" }),
    s("timeline", { task: 2334, status: "Running" }),
    s("goal", { task: 2294 }),
  ];
  const tree = buildTaskTree(snap(tasks, linked), sessions, {
    openSessionId: "block",
    ownSeconds: new Map([
      ["block", 1920],
      ["replay", 120],
    ]),
  });

  // Viktor, 6 Dec 2026: "timelnie again needs to know that tasks have subtasasks.. i dont think its preoprly
  // hierarchized".
  it("the task on now and its parents come first and open; every other top task follows", () => {
    const { sections, open } = timelineSections(tree, tasks, now);
    expect(sections.map((sec) => [sec.label, sec.nodes.map((n) => n.task.number)])).toEqual([
      // On now: #2334 inside #2295 inside #2037; next: #2294 inside #2053. The missed #2232 is not on, and the
      // workday at Frontier #1974 is a place, a line under now.
      ["Now and next", [2037, 2053]],
      ["Other work", [2232, 2091]],
    ]);
    expect([...open].sort()).toEqual([2037, 2295, 2334]);
    expect(timelineSections(tree, tasks, now).place?.task.number).toBe(1974);
  });

  it("keeps a timed controller call visible once outside folded workers without changing planner ownership", () => {
    const day = [
      t(2037, { type: "worker" }),
      t(2306, { parent: 2037, type: "worker" }),
      t(3217, { parent: 2306, type: "controller", startDate: "2026-12-23T18:00", dueDate: "2026-12-23T18:30" }),
      t(3218, { parent: 3217, type: "worker" }),
      t(3219, { parent: 2306, type: "controller", dueDate: "2026-12-23" }),
    ];
    const tree = buildTaskTree(snap(day), []);
    for (const time of ["08:00", "18:10"]) {
      const { sections } = timelineSections(tree, day, "2026-12-23T" + time + ":00");
      expect(sections.map((s) => [s.key, numbers(s.nodes)])).toEqual([
        ["next", [[3217, 0, [[3218, 1, []]]]]],
        ["other", [[2037, 0, [[2306, 1, [[3219, 2, []]]]]]]],
      ]);
    }
    expect(tree.byNumber.get(3217)?.task.parent).toBe(2306);
    const late = timelineSections(tree, day, "2026-12-23T19:00:00");
    expect(late.sections.map((s) => s.key)).toEqual(["other"]);
    expect(late.sections[0].nodes.map((n) => n.task.number)).toContain(3217);
  });

  // Viktor, 7 Dec 2026: "the nesting itself or prioritization in the timleine should only be based on what is the next
  // active / controller task going to be", "let's not do the unnesting for now".
  it("the Timeline is ordered by his attention: the task on now, his next controller tasks, then the background", () => {
    const at = "2026-12-07T14:07:00";
    const day = [
      t(2403, { title: "Get 10 creators who paid", startDate: "2026-12-07", dueDate: "2026-12-13T23:59" }),
      t(2295, { parent: 2403, type: "controller", startDate: "2026-12-07T12:50", dueDate: "2026-12-07T14:20" }),
      // A /do-subtask slot: untyped, a controller by its window.
      t(2268, { parent: 2295, startDate: "2026-12-07T13:40", dueDate: "2026-12-07T14:20" }),
      t(2407, { parent: 2295, type: "worker", startDate: "2026-12-07T13:00", dueDate: "2026-12-08" }),
      t(2269, { parent: 2295, startDate: "2026-12-06", dueDate: "2026-12-11" }),
      t(2402, { parent: 2403, startDate: "2026-12-07T16:20", dueDate: "2026-12-07T17:50" }),
      t(2399, { parent: 2403, startDate: "2026-12-07T14:35", dueDate: "2026-12-07T16:05" }),
      t(2404, { parent: 2403, startDate: "2026-12-07T11:25", dueDate: "2026-12-07T12:15", status: "unmarked" }),
      t(2342, { parent: 2403, startDate: "2026-12-07", dueDate: "2026-12-08" }),
      t(2037, { startDate: "2026-12-06", dueDate: "2026-12-11" }),
      t(1974, { type: "worker", startDate: "2026-12-07T13:00", dueDate: "2026-12-07T18:30" }),
      t(2600, { startDate: "2026-12-07T20:00", dueDate: "2026-12-07T20:30" }),
    ];
    const dayTree = buildTaskTree(snap(day, [t(2332, { parent: 2295, status: "done" })]), []);
    const { sections, open } = timelineSections(dayTree, day, at);
    expect(sections.map((sec) => [sec.label, sec.nodes.map((n) => n.task.number)])).toEqual([
      ["Now and next", [2295, 2403, 2600]],
      ["Other work", [1974, 2037]],
    ]);
    // Only the branch of the task on now is open; the next block is closed.
    expect([...open].sort()).toEqual([2268, 2295]);
    const order = (n: number) => {
      const o = orderParts(dayTree.byNumber.get(n)!, at);
      return [o.lead, o.workers, o.done].map((list) => list.map((p) => p.task.number));
    };
    // The morning's #2404 has ended unmarked: it is not among the planned.
    expect(order(2403)).toEqual([[2295, 2399, 2402], [2342], []]);
    expect(orderParts(dayTree.byNumber.get(2403)!, at).ended.map((p) => p.task.number)).toEqual([2404]);
    expect(order(2295)).toEqual([[2268], [2269, 2407], [2332]]);
    // #2410, 7 Dec 2026: an open worker with no session and no controller above it whose slot is running or ahead.
    const orphanTree = buildTaskTree(
      snap([
        ...day,
        t(2700, { parent: 2404, type: "worker" }),
        t(2701, { parent: 2399, type: "worker" }),
        t(2702, { parent: 2403, type: "worker" }),
        t(2703, { parent: 2403, type: "worker" }),
        t(2704, { parent: 2403, type: "worker", status: "done" }),
      ]),
      [s("busy", { task: 2703 })],
    );
    // Under the passed #2404: orphan; under the coming #2399: not; under the week goal only: orphan, like the workday
    // #1974 with nothing above it; with a session:
    // not; done: not.
    expect([...orphans(orphanTree, at)].sort()).toEqual([1974, 2700, 2702]);
    const on = (n: number) => rowFacts(dayTree.byNumber.get(n)!, at, zone, false).on;
    expect([2268, 2295, 2403, 1974].map(on)).toEqual([true, true, false, false]);
  });

  // Viktor, 9 Dec 2026 13:45: "where is block 2 todays in the teimmeline.. and why are the old blocks ther eplanned
  // that doesnt'make any snese".
  it("today's Block 2 is in the time order though nested in Block 1, and old blocks are never among the planned", () => {
    const at = "2026-12-09T13:43:00";
    const day = [
      t(2403, { startDate: "2026-12-07", dueDate: "2026-12-13T23:59" }),
      t(2509, { parent: 2403, startDate: "2026-12-09T12:35", dueDate: "2026-12-09T14:05" }),
      // Today's Block 2, wrongly put inside today's Block 1, with a part of its own.
      t(2462, { parent: 2509, startDate: "2026-12-09T14:15", dueDate: "2026-12-09T15:45" }),
      t(2463, { parent: 2462, type: "worker" }),
      t(2510, { parent: 2509, type: "worker" }),
      t(2520, { parent: 2403, startDate: "2026-12-09T16:00", dueDate: "2026-12-09T17:30" }),
      // Monday's blocks, not done, with open parts: one background, one with a slot today.
      t(2295, { parent: 2403, status: "changed", startDate: "2026-12-07T12:50", dueDate: "2026-12-07T14:20" }),
      t(2407, { parent: 2295, type: "worker" }),
      t(2402, { parent: 2403, status: "missed", startDate: "2026-12-07T16:20", dueDate: "2026-12-07T17:50" }),
      t(2530, { parent: 2402, startDate: "2026-12-09T19:15", dueDate: "2026-12-09T20:00" }),
    ];
    const tree = buildTaskTree(snap(day, [t(2332, { parent: 2295, status: "done" })]), []);
    const order = (n: number) => {
      const o = orderParts(tree.byNumber.get(n)!, at);
      return [o.lead, o.workers, o.ended, o.done].map((list) => list.map((p) => p.task.number));
    };
    // lead, background, ended, done
    expect(order(2403)).toEqual([[2509, 2462, 2520, 2530], [2407], [2295, 2402], []]);
    expect(order(2509)).toEqual([[], [2510], [], []]);
    expect(order(2462)).toEqual([[], [2463], [], []]);
    // Under an old block only what was done stays.
    expect(order(2295)).toEqual([[], [], [], [2332]]);
    expect(order(2402)).toEqual([[], [], [], []]);
  });

  // Viktor, 7 Dec 2026, on #2066 tinted with "1h 02m left" while Communication practice was the real item: "why does
  // it say i should work from home till 22:30".
  it("it never says he should work from home till 22:30: a place is a context line, the item inside it is on now", () => {
    const day = [
      t(2066, { title: "Work from home", startDate: "2026-12-07T20:15", dueDate: "2026-12-07T22:30" }),
      t(2067, { startDate: "2026-12-07T21:30", dueDate: "2026-12-07T22:00" }),
      t(2061, { startDate: "2026-12-07T21:45", dueDate: "2026-12-07T22:00" }),
      // A typed block around a slot of another task stays a block.
      t(2295, { type: "controller", startDate: "2026-12-07T20:00", dueDate: "2026-12-07T23:00" }),
    ];
    const tree = buildTaskTree(snap(day), []);
    const cases: [string, number | null, number[], number[]][] = [
      // now, the place, the rows of Now and next, the tasks on now
      ["2026-12-07T21:35:00", 2066, [2295, 2067, 2061], [2067, 2295]],
      // Before anything inside it has begun, nothing of the place is on now either.
      ["2026-12-07T20:30:00", 2066, [2295, 2067, 2061], [2295]],
      // After its window it is a row like any other.
      ["2026-12-07T22:45:00", null, [2295], [2295]],
    ];
    for (const [at, place, rows, on] of cases) {
      const trees = timelineSections(tree, day, at);
      expect(trees.place?.task.number ?? null, at).toBe(place);
      expect(
        trees.sections[0]!.nodes.map((n) => n.task.number),
        at,
      ).toEqual(rows);
      expect([...trees.open].sort(), at).toEqual(on);
      expect(rowFacts(tree.byNumber.get(2066)!, at, zone, true).on, at).toBe(false);
    }
  });

  it("a row says what runs, for how long and how long is left, at any depth", () => {
    const cases: [number, boolean, Partial<RowFacts>][] = [
      // number, heads a section, what it says
      [
        2295,
        true,
        {
          on: true,
          timeIn: "43m in",
          timeLeft: "47m left",
          soon: null,
          working: "2 working",
          meta: ["14:45 to 16:15", "1 of 4 done", "you 34m"],
        },
      ],
      // A part with its own time is on with its own clock.
      [2334, false, { on: true, timeIn: "28m in", timeLeft: "17m left", working: "working" }],
      // A part without a timed window has no clock; its parent's counts.
      [1985, false, { on: false, timeIn: null, timeLeft: null, share: null, working: "working", meta: ["you 2m"] }],
      [2296, false, { on: false, working: null, meta: ["no session"] }],
      [2332, false, { on: false, timeIn: null, timeLeft: null, meta: [] }],
      // An untyped workday of a day or less is his: on, with or without a session.
      // A place is never on now.
      [1974, true, { on: false, timeIn: "2h 28m in", timeLeft: "3h 02m left", meta: ["13:00 to 18:30"] }],
      // A window from another day says only what is left.
      [2091, true, { timeIn: null, timeLeft: "17h 02m left", meta: ["Sat 11:50 to Mon 08:30"] }],
      [2294, true, { on: false, soon: "in 1h 02m", timeLeft: null, meta: ["16:30 to 18:00"] }],
      [2053, true, { timeIn: null, timeLeft: null, meta: ["0 of 1 done"] }],
      [2232, true, { timeIn: null, timeLeft: null, meta: ["from 08:00", "missed"] }],
    ];
    for (const [number, root, facts] of cases)
      expect(rowFacts(tree.byNumber.get(number)!, now, zone, root), `#${number}`).toMatchObject(facts);
    expect(rowFacts(tree.byNumber.get(2295)!, now, zone, true).share).toBeCloseTo(43 / 90);
  });
});

it("completed workers do not imply block progress", () => {
  for (const block of [
    { title: "Block 1" },
    { description: "Work in this block: #3" },
    { description: "Main work: #3\nSupporting work: #4" },
  ]) {
    const tree = buildTaskTree(
      snap([
        t(1, block),
        t(2, { ...block, progress: 30 }),
        t(3, { parent: 1, status: "done" }),
        t(4, { parent: 2, status: "done" }),
      ]),
      [],
    );
    expect(tree.byNumber.get(1)?.percent).toBe(0);
    expect(tree.byNumber.get(2)?.percent).toBe(30);
  }
});
