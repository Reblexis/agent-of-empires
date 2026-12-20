import { describe, expect, it } from "vitest";

import { buildTaskGroups, NO_TASK_GROUP_ID } from "./sidebarGroups";
import { type TaskInfo, parseTaskInput, sessionTask, taskLabel, titleInCard } from "./sessionTask";
import { plannerTaskMap, type PlannerSnapshot, type PlannerTask } from "./plannerTimeline";
import type { SessionResponse, Workspace } from "./types";
import { listedSessions } from "./sessionFocus";

const s = (id: string, over: Partial<SessionResponse> = {}) =>
  ({ id, title: id, status: "Idle", priority: 0, group_path: "", ...over }) as SessionResponse;
const ws = (...sessions: SessionResponse[]) =>
  ({ id: `ws-${sessions[0]!.id}`, sessions, status: "idle" }) as unknown as Workspace;
const build = (workspaces: Workspace[], hidden: string[] = [], titles: [number, string][] = []) =>
  buildTaskGroups(workspaces, {
    idleDecayWindowMs: 0,
    sortMode: "attention",
    tasks: new Map(titles.map(([n, title]) => [n, { title, progress: null }])),
    isCollapsed: () => false,
    areSubsessionsHidden: (id) => hidden.includes(id),
  });
describe("a session's task", () => {
  it("is its own, else its nearest ancestor's, else none", () => {
    const byId = new Map([
      ["p", s("p", { task: 12 })],
      ["q", s("q")],
      ["mid", s("mid", { parent_session_id: "p" })],
      ["loop-a", s("loop-a", { parent_session_id: "loop-b" })],
      ["loop-b", s("loop-b", { parent_session_id: "loop-a" })],
    ]);
    const cases: [Partial<SessionResponse>, number | null][] = [
      [{ task: 7 }, 7],
      [{ task: 7, parent_session_id: "p" }, 7],
      [{ parent_session_id: "p" }, 12],
      [{ parent_session_id: "q" }, null],
      // Through a parent without a task to the grandparent's.
      [{ parent_session_id: "mid" }, 12],
      [{ parent_session_id: "loop-a" }, null],
      [{ parent_session_id: "gone" }, null],
      [{}, null],
    ];
    for (const [over, want] of cases) expect(sessionTask(s("x", over), byId), JSON.stringify(over)).toBe(want);
    expect(taskLabel(12, new Map([[12, { title: "Call the painter", progress: null }]]))).toBe("#12 Call the painter");
    expect(taskLabel(13, new Map())).toBe("#13");
    const typed: [string, number | null | "invalid"][] = [
      ["1915", 1915],
      [" #12 ", 12],
      ["", null],
      ["0", "invalid"],
      ["12a", "invalid"],
      ["-3", "invalid"],
    ];
    for (const [raw, want] of typed) expect(parseTaskInput(raw), raw).toBe(want);
    const titles: [string, number | null, string][] = [
      ["#1915 aoe shows which sessions need you", 1915, "aoe shows which sessions need you"],
      ["#1915 aoe shows", 1916, "#1915 aoe shows"],
      ["#19150 other task", 1915, "#19150 other task"],
      ["Daily goals", 12, "Daily goals"],
      ["#12", 12, "#12"],
      ["#12 x", null, "#12 x"],
    ];
    for (const [title, task, want] of titles) expect(titleInCard(title, task), title).toBe(want);
  });
});

describe("tasks inside tasks", () => {
  const info = (parents: [number, number | null][]) =>
    new Map(parents.map(([n, parent]) => [n, { title: `t${n}`, progress: null, parent }]));
  const nested = (workspaces: Workspace[], parents: [number, number | null][]) =>
    buildTaskGroups(workspaces, {
      idleDecayWindowMs: 0,
      sortMode: "attention",
      tasks: info(parents),
      isCollapsed: () => false,
      areSubsessionsHidden: () => false,
    });
  const shape = (groups: ReturnType<typeof nested>) => groups.map((g) => [g.task?.number, g.task?.parent ?? null]);

  it("keeps the reassociated worker under its visible owner after the block ends", () => {
    const controller = {
      title: "Block 1",
      progress: null,
      type: "controller" as const,
      mainId: "block",
      startDate: "2026-12-20T10:00",
      dueDate: "2026-12-20T11:00",
      description: "Intended: #2925, #3110, #29250",
      parent: null as number | null,
    };
    const worker = {
      title: "Reused",
      progress: 10,
      type: "worker" as const,
      mainId: "reuse",
      parent: null as number | null,
    };
    const sessions = [ws(s("block", { task: 3113 })), ws(s("reuse", { task: 2925 }))];
    const rows = (now = "2026-12-20T10:30") =>
      shape(
        buildTaskGroups(sessions, {
          idleDecayWindowMs: 0,
          sortMode: "attention",
          now,
          isCollapsed: () => false,
          areSubsessionsHidden: () => false,
          tasks: new Map<number, TaskInfo>([
            [3113, controller],
            [2925, worker],
            [99, { title: "Real parent", progress: null }],
          ]),
        }),
      );
    expect(rows()).toContainEqual([2925, null]);
    sessions[1]!.sessions[0]!.parent_session_id = "block";
    expect(rows()).toEqual([
      [3113, null],
      [2925, 3113],
    ]);
    expect(worker.parent).toBeNull();
    expect(rows("2026-12-20T11:30")).toContainEqual([2925, 3113]);
    worker.parent = 99;
    expect(rows()).toContainEqual([2925, 99]);
    worker.parent = null;
    sessions.push(ws(s("other", { task: 2925 })));
    expect(rows()).toContainEqual([2925, null]);
    sessions.pop();
    controller.parent = 2925;
    expect(rows()).toEqual([
      [2925, null],
      [3113, 2925],
    ]);
    controller.parent = null;
    controller.description = "Intended: #29250";
    expect(rows()).toContainEqual([2925, 3113]);
  });

  it("does not flatten a worker when its visible parent has a hidden parent or no timeline row", () => {
    const ancestor = s("old", { task: 2620, hidden_at: "2026-12-12" });
    const lead = s("lead", { task: 2743, parent_session_id: "old" });
    const worker = s("child", { task: 3119, parent_session_id: "lead" });
    const rows = (...sessions: SessionResponse[]) => shape(build(listedSessions(sessions).map((x) => ws(x))));
    expect(rows(ancestor, lead, worker)).toEqual([
      [2743, null],
      [3119, 2743],
    ]);
    expect(rows(ancestor, worker)).toEqual([[3119, null]]);
    expect(rows({ ...ancestor, hidden_at: null }, { ...lead, hidden_at: "2026-12-20" }, worker)).toContainEqual([
      3119,
      null,
    ]);
    expect(rows({ ...lead, archived_at: "2026-12-20" }, worker)).toContainEqual([3119, null]);
    const cycle = rows({ ...lead, parent_session_id: "child" }, worker);
    expect(cycle).toHaveLength(2);
    expect(cycle.every(([, parent]) => parent === null)).toBe(true);
  });

  it("a task's card follows its parent's, which is listed even without a session, to any depth", () => {
    const groups = nested(
      [ws(s("block", { task: 3, signal: "info" })), ws(s("other", { task: 9, signal: "done" }))],
      [
        [1, null],
        [2, 1],
        [3, 2],
      ],
    );
    expect(shape(groups)).toEqual([
      [1, null],
      [2, 1],
      [3, 2],
      [9, null],
    ]);
    expect(groups[0]!.workspaces).toEqual([]);
  });

  it("a card takes its place in the list from the most pressing session inside it", () => {
    const groups = nested(
      [
        ws(s("goal", { task: 1, signal: "done" })),
        ws(s("part", { task: 2, signal: "answer", priority: 9 })),
        ws(s("calm", { task: 3, signal: "info" })),
        ws(s("ask", { task: 4, signal: "answer", priority: 2 })),
      ],
      [
        [1, null],
        [2, 1],
        [3, 1],
      ],
    );
    expect(shape(groups)).toEqual([
      [1, null],
      [2, 1],
      [3, 1],
      [4, null],
    ]);
  });

  it("a parent the planner does not list, or a circle of parents, leaves top cards", () => {
    const cases: [number, number | null][][] = [
      [[2, 77]],
      [
        [2, 3],
        [3, 2],
      ],
      [[2, 2]],
    ];
    for (const parents of cases) {
      const groups = nested([ws(s("a", { task: 2 }))], parents);
      expect(
        groups.filter((g) => g.workspaces.length > 0).map((g) => g.task?.number),
        JSON.stringify(parents),
      ).toEqual([2]);
      expect(groups.find((g) => g.task?.number === 2)!.task!.parent ?? null, JSON.stringify(parents)).toBeNull();
    }
  });
});

describe("only the task that is on now asks", () => {
  const NOW = "2026-12-01T14:00:00";
  const groups = () =>
    buildTaskGroups(
      [
        ws(s("on", { task: 1, signal: "answer", priority: 3 })),
        ws(s("soon", { task: 2, signal: "answer", priority: 8 })),
        ws(s("losing", { task: 2, signal: "answer", priority: 9 })),
        ws(s("read", { task: 2, signal: "info", priority: 5 })),
        ws(s("gone", { task: 3, signal: "answer", priority: 5 })),
        ws(s("unknown", { task: 4, signal: "answer", priority: 2 })),
        ws(s("free", { signal: "answer", priority: 1 })),
      ],
      {
        idleDecayWindowMs: 0,
        sortMode: "attention",
        now: NOW,
        tasks: new Map([
          [1, { title: "a", progress: null, startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
          [2, { title: "b", progress: null, startDate: "2026-12-01T15:30", dueDate: "2026-12-01T17:00" }],
          [3, { title: "c", progress: null, startDate: "2026-12-01T09:00", dueDate: "2026-12-01T10:00" }],
        ]),
        isCollapsed: () => false,
        areSubsessionsHidden: () => false,
      },
    );
  const signals = (g: ReturnType<typeof groups>[number]) =>
    Object.fromEntries(g.workspaces.map((v) => [v.workspace.sessions[0]!.id, v.workspace.sessions[0]!.signal]));

  it("an answer waits in a card that is coming up or overdue, and is red in the one on now", () => {
    const by = new Map(groups().map((g) => [g.task?.number ?? null, g]));
    expect([1, 2, 3, 4].map((n) => by.get(n)!.task!.slot?.label)).toEqual(["now", "at 15:30", "overdue", undefined]);
    expect(signals(by.get(1)!)).toEqual({ on: "answer" });
    // Something losing stays red whatever the time; information is untouched.
    expect(signals(by.get(2)!)).toEqual({ soon: "waiting", losing: "answer", read: "info" });
    expect(signals(by.get(3)!)).toEqual({ gone: "waiting" });
    // A task the planner does not list, and no task at all, are never held.
    expect(signals(by.get(4)!)).toEqual({ unknown: "answer" });
    expect(signals(by.get(null)!)).toEqual({ free: "answer" });
  });

  it("the card on now comes first, whatever the others ask", () => {
    expect(groups().map((g) => g.task?.number ?? null)).toEqual([1, 2, 4, 3, null]);
  });
});

// Viktor, 1 Dec 2026, on the #1793 block showing one session while #2120 to #2124 were its subtasks: "why isnt it as
// proper subtask session of this block".
describe("subtask sessions of a block", () => {
  const t = (number: number, status: string, parent: number | null = null) =>
    ({ id: `id${number}`, number, title: `t${number}`, status, parent, startDate: null, dueDate: null }) as PlannerTask;
  it("a done subtask's session sits inside its parent's card, also when the parent is changed", () => {
    const snapshot = {
      tasks: [t(2122, "open", 1793)],
      linked: [t(1793, "changed"), t(2120, "done", 1793), t(2121, "done", 1793)],
      timeZone: "UTC",
    } as unknown as PlannerSnapshot;
    const tasks = plannerTaskMap(snapshot);
    expect([...tasks].map(([n, i]) => [n, i.closed ?? false])).toEqual([
      [2122, false],
      [1793, true],
      [2120, true],
      [2121, true],
    ]);
    const groups = buildTaskGroups(
      [
        ws(s("block", { task: 1793, signal: "info" })),
        ws(s("phil", { task: 2120, signal: "done" })),
        ws(s("dunk", { task: 2121, signal: "done" })),
        ws(s("teri", { task: 2122, signal: "info" })),
      ],
      {
        idleDecayWindowMs: 0,
        sortMode: "attention",
        tasks,
        isCollapsed: () => false,
        areSubsessionsHidden: () => false,
      },
    );
    const shape = groups.map((g) => [g.task?.number, g.task?.parent ?? null]);
    expect(shape.slice(0, 2)).toEqual([
      [1793, null],
      [2122, 1793],
    ]);
    expect(shape.slice(2).sort()).toEqual([
      [2120, 1793],
      [2121, 1793],
    ]);
  });
});

// docs/guides/session-tasks.md "Tasks inside tasks", docs/guides/session-focus.md
describe("hidden sessions still show their task cards", () => {
  const t = (number: number, status: string, parent: number | null = null) =>
    ({ id: `id${number}`, number, title: `t${number}`, status, parent, startDate: null, dueDate: null }) as PlannerTask;
  it("draws a card only for a visible session; a done or missed task without one is not drawn around its parts", () => {
    const HID = "2026-12-07T10:00:00Z";
    const snapshot = {
      tasks: [
        t(2037, "done"),
        t(2295, "open", 2037),
        t(2053, "missed"),
        t(2294, "done", 2053),
        t(2353, "done", 2294),
        t(2254, "done"),
        t(2010, "open"),
        t(2400, "open"),
        t(2401, "open", 2400),
      ],
      timeZone: "UTC",
    } as unknown as PlannerSnapshot;
    const sessions = [
      s("block2", { task: 2295, signal: "info" }),
      s("post", { task: 2353, signal: "info" }),
      s("outbound", { task: 2254, signal: "info" }),
      s("parked", { task: 2010, signal: "answer", priority: 7, hidden_at: HID }),
      s("parked-too", { task: 2037, signal: "info", hidden_at: HID }),
      s("part", { task: 2401, signal: "info" }),
    ];
    const groups = buildTaskGroups(
      listedSessions(sessions).map((x) => ws(x)),
      {
        idleDecayWindowMs: 0,
        sortMode: "attention",
        tasks: plannerTaskMap(snapshot),
        isCollapsed: () => false,
        areSubsessionsHidden: () => false,
      },
    );
    const shape = groups.map((g) => [g.task?.number, g.task?.parent ?? null]);
    // An open parent is still drawn around its part without a session of its own.
    expect(shape.sort()).toEqual([
      [2254, null],
      [2295, null],
      [2353, null],
      [2400, null],
      [2401, 2400],
    ]);
  });
});

describe("the list by task", () => {
  it("groups sessions under their task, the most pressing task first and No task last", () => {
    const groups = build(
      [
        ws(s("free", { signal: "answer", priority: 9 })),
        ws(s("done", { task: 1, signal: "done" })),
        ws(s("info", { task: 2, signal: "info", priority: 9 })),
        ws(s("ask-low", { task: 3, signal: "answer", priority: 2 })),
        ws(s("ask-high", { task: 4, signal: "answer", priority: 6 })),
        ws(s("yellow", { task: 5, signal: "unset" })),
        ws(s("running", { task: 6, status: "Running", signal: null })),
      ],
      [],
      [[4, "Expected time"]],
    );
    expect(groups.map((g) => g.displayName)).toEqual(["#4 Expected time", "#3", "#5", "#2", "#6", "#1", "No task"]);
    expect(groups.at(-1)!.id).toBe(NO_TASK_GROUP_ID);
  });

  it("orders a card's sessions by how pressing they are", () => {
    const groups = build([
      ws(s("done", { task: 8, signal: "done" })),
      ws(s("info", { task: 8, signal: "info", priority: 9 })),
      ws(s("running", { task: 8, status: "Running", signal: null })),
      ws(s("ask-low", { task: 8, signal: "answer", priority: 2 })),
      ws(s("ask-high", { task: 8, signal: "answer", priority: 7 })),
    ]);
    // No creation times here, so the first listed is the main one; the rest follow by how pressing they are.
    const ids = groups[0]!.workspaces.map((v) => v.workspace.sessions[0]!.id);
    expect(ids.slice(1)).toEqual(["ask-low", "info", "running", "done"]);
    expect(ids[0]).toBe("ask-high");
  });

  it("the oldest top session is the task's main one, with the others and its subsessions under it", () => {
    const groups = build([
      ws(s("late", { task: 8, created_at: "2026-11-30T10:00:00Z", signal: "answer", priority: 9 })),
      ws(s("first", { task: 8, created_at: "2026-11-29T10:00:00Z", signal: "done" })),
      ws(s("child", { parent_session_id: "first", created_at: "2026-11-30T11:00:00Z" })),
      ws(s("grandchild", { parent_session_id: "child", created_at: "2026-11-30T12:00:00Z" })),
      ws(s("orphan", { parent_session_id: "gone" })),
    ]);
    const rows = groups[0]!.workspaces.map((v) => [v.workspace.sessions[0]!.id, v.depth, !!v.isMain]);
    expect(rows[0]).toEqual(["first", 0, true]);
    expect(rows).toContainEqual(["late", 1, false]);
    expect(rows).toContainEqual(["child", 1, false]);
    // Any depth: a subsession's subsession sits one level further in, right after it.
    const at = rows.findIndex((r) => r[0] === "child");
    expect(rows[at + 1]).toEqual(["grandchild", 2, false]);
    // The No task card has no main session; a subsession whose parent is not listed is a top row.
    const free = groups.at(-1)!;
    expect(free.id).toBe(NO_TASK_GROUP_ID);
    expect(free.workspaces.map((v) => [v.workspace.sessions[0]!.id, v.depth, !!v.isMain])).toEqual([
      ["orphan", 0, false],
    ]);
  });

  it("a loop of parents is still listed", () => {
    const groups = build([ws(s("a", { parent_session_id: "b" })), ws(s("b", { parent_session_id: "a" }))]);
    expect(groups[0]!.workspaces.map((v) => v.workspace.sessions[0]!.id).sort()).toEqual(["a", "b"]);
  });

  it("hides a parent's subsessions and lets its dot speak for them", () => {
    const groups = build(
      [
        ws(s("main", { task: 8, created_at: "2026-01-01T00:00:00Z" })),
        ws(s("parent", { task: 8, created_at: "2026-01-02T00:00:00Z", signal: "done" })),
        ws(s("child", { parent_session_id: "parent", signal: "answer" })),
      ],
      ["ws-parent"],
    );
    expect(groups[0]!.workspaces.map((v) => v.workspace.sessions[0]!.id)).toEqual(["main", "parent"]);
    const view = groups[0]!.workspaces[1]!;
    expect(view.subsessionsHidden).toBe(true);
    expect(view.subtree!.map((x) => x.id)).toEqual(["parent", "child"]);
  });
});
