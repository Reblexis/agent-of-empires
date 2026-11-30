import { describe, expect, it } from "vitest";

import { buildTaskGroups, NO_TASK_GROUP_ID } from "./sidebarGroups";
import { parseTaskInput, sessionTask, taskLabel, titleInCard } from "./sessionTask";
import type { SessionResponse, Workspace } from "./types";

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
const shape = (groups: ReturnType<typeof build>) =>
  groups.map((g) => [
    g.displayName,
    g.workspaces.map((v) => (v.isSubsession ? "> " : "") + v.workspace.sessions[0]!.id),
  ]);

describe("a session's task", () => {
  it("is its own, else its parent's, else none", () => {
    const byId = new Map([
      ["p", s("p", { task: 12 })],
      ["q", s("q")],
    ]);
    const cases: [Partial<SessionResponse>, number | null][] = [
      [{ task: 7 }, 7],
      [{ task: 7, parent_session_id: "p" }, 7],
      [{ parent_session_id: "p" }, 12],
      [{ parent_session_id: "q" }, null],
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
    expect(shape(groups)).toEqual([["#8", ["ask-high", "ask-low", "info", "running", "done"]]]);
  });

  it("lists a subsession right after its parent, under the parent's task", () => {
    const groups = build([
      ws(s("child-b", { parent_session_id: "parent" })),
      ws(s("other", { task: 8 })),
      ws(s("parent", { task: 8 })),
      ws(s("orphan", { parent_session_id: "gone" })),
    ]);
    const byName = Object.fromEntries(shape(groups));
    expect(byName["#8"]).toHaveLength(3);
    const rows = byName["#8"] as string[];
    expect(rows[rows.indexOf("parent") + 1]).toBe("> child-b");
    // A subsession whose parent is not listed is a top row.
    expect(byName["No task"]).toEqual(["orphan"]);
    const parentView = groups[0]!.workspaces.find((v) => v.workspace.sessions[0]!.id === "parent")!;
    expect(parentView.subsessionCount).toBe(1);
    expect(parentView.subsessionsHidden).toBe(false);
  });

  it("hides a parent's subsessions and lets its dot speak for them", () => {
    const groups = build(
      [ws(s("parent", { task: 8, signal: "done" })), ws(s("child", { parent_session_id: "parent", signal: "answer" }))],
      ["ws-parent"],
    );
    expect(shape(groups)).toEqual([["#8", ["parent"]]]);
    const view = groups[0]!.workspaces[0]!;
    expect(view.subsessionsHidden).toBe(true);
    expect(view.subtree!.map((x) => x.id)).toEqual(["parent", "child"]);
  });
});
