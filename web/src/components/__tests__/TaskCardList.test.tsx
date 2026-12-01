// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { TaskCardList } from "../sidebar/TaskCardList";
import type { ListContext } from "../sidebar/GroupLists";
import { buildTaskGroups } from "../../lib/sidebarGroups";
import { standingSummary } from "../../lib/sessionSignal";
import type { SessionResponse, Workspace } from "../../lib/types";

vi.mock("../sidebar/SessionRow", () => ({
  SessionRow: (p: {
    workspace: Workspace;
    inCard?: { task: number | null };
    cardTop?: React.ReactNode;
    subsessions?: { hidden: boolean; onToggle: () => void };
  }) => (
    <div data-testid="row" data-task={String(p.inCard?.task)} data-main={p.cardTop ? "yes" : undefined}>
      {p.cardTop}
      {p.subsessions && (
        <button
          type="button"
          data-testid="toggle"
          data-hidden={String(p.subsessions.hidden)}
          onClick={p.subsessions.onToggle}
        />
      )}
      <span data-testid="row-title">{p.workspace.sessions[0]!.title}</span>
    </div>
  ),
}));

afterEach(cleanup);

const s = (id: string, over: Partial<SessionResponse> = {}) =>
  ({ id, title: id, status: "Idle", priority: 0, group_path: "", ...over }) as SessionResponse;
const ws = (session: SessionResponse) =>
  ({ id: `ws-${session.id}`, sessions: [session], status: "idle" }) as unknown as Workspace;

function renderCards(sessions: SessionResponse[], collapsed: string[] = [], parents: [number, number | null][] = []) {
  const groups = buildTaskGroups(sessions.map(ws), {
    idleDecayWindowMs: 0,
    sortMode: "attention",
    tasks: new Map([
      [1976, { title: "Get Feedglade to a stable version by using it on your two channels", progress: 30 }],
      ...parents.map(([n, parent]) => [n, { title: `Task ${n}`, progress: null, parent }] as const),
    ]),
    isCollapsed: (id) => collapsed.includes(id),
    areSubsessionsHidden: () => false,
  });
  const onToggle = vi.fn();
  const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
  render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={onToggle} />);
  return { onToggle };
}
const card = (task: string) => screen.getAllByTestId("task-card").find((c) => c.getAttribute("data-task") === task)!;

describe("standing summary", () => {
  it("names the most pressing kind and how many sessions are in it", () => {
    const cases: [Partial<SessionResponse>[], string, string][] = [
      [[{ signal: "answer" }, { signal: "info" }], "answer", "1 needs you"],
      [[{ signal: "answer" }, { signal: "answer" }], "answer", "2 need you"],
      [[{ signal: "unset" }, { signal: "info" }], "unset", "1 unreported"],
      [[{ signal: "info" }, { status: "Running", signal: null }], "info", "1 to read"],
      [[{ status: "Running", signal: null }, { signal: "done" }], "working", "1 working"],
      [[{ signal: "done" }, { signal: "done" }], "done", "done"],
      [[{ status: "Stopped", signal: null }], "none", ""],
      // An archived session says nothing about where the task stands.
      [[{ signal: "answer", archived_at: "2026-01-01T00:00:00Z" }, { signal: "done" }], "done", "done"],
    ];
    for (const [sessions, kind, text] of cases) {
      const got = standingSummary(sessions.map((o, i) => s(`x${i}`, o)));
      expect([got.kind, got.text], JSON.stringify(sessions)).toEqual([kind, text]);
    }
  });
});

describe("the task cards", () => {
  it("a task is a card with its number, standing, full title, progress and its sessions", () => {
    renderCards([
      s("a", { task: 1976, status: "Running", signal: null, title: "Feedglade channels" }),
      s("b", { task: 1976, signal: "info", priority: 3 }),
      s("c", { task: 7, signal: "answer", priority: 5 }),
      s("free", { signal: "done" }),
    ]);
    const feedglade = within(card("1976"));
    expect(feedglade.getByTestId("task-card-title").textContent).toBe(
      "Get Feedglade to a stable version by using it on your two channels",
    );
    expect(feedglade.getByTestId("task-card-standing").textContent).toBe("1 to read");
    expect(feedglade.getByTestId("task-card-meta").textContent).toBe("30%");
    expect(feedglade.getAllByTestId("row")).toHaveLength(2);
    expect(feedglade.getAllByTestId("row")[0]!.getAttribute("data-task")).toBe("1976");
    // A task the planner does not know shows its number and how many sessions it has.
    const unknown = within(card("7"));
    expect(unknown.queryByTestId("task-card-title")).toBeNull();
    expect(unknown.getByTestId("task-card-meta").textContent).toBe("1 session");
    expect(unknown.getByTestId("task-card-standing").textContent).toBe("1 needs you");
    // No task is its own card, last, and nothing here looks like a folder.
    const cards = screen.getAllByTestId("task-card").map((c) => c.getAttribute("data-task"));
    expect(cards).toEqual(["7", "1976", "none"]);
    expect(within(card("none")).getByText("No task")).not.toBeNull();
  });

  it("the top of a task's card is its main session, and nesting goes to any depth", () => {
    renderCards([
      s("main", { task: 9, created_at: "2026-01-01T00:00:00Z", signal: "done" }),
      s("child", { parent_session_id: "main", created_at: "2026-01-02T00:00:00Z", signal: "info" }),
      s("grandchild", {
        parent_session_id: "child",
        created_at: "2026-01-03T00:00:00Z",
        signal: "answer",
        priority: 4,
      }),
      s("sibling", { task: 9, created_at: "2026-01-04T00:00:00Z", signal: "info", priority: 1 }),
    ]);
    const nine = within(card("9"));
    // The card's top is a session row carrying the task's summary, not a holder.
    const main = nine.getAllByTestId("row").find((r) => r.getAttribute("data-main") === "yes")!;
    expect(within(main).getByTestId("row-title").textContent).toBe("main");
    expect(within(main).getByTestId("task-card-standing").textContent).toBe("1 needs you");
    expect(nine.queryByTestId("task-card-header")).toBeNull();
    // A session with subsessions is the same card one level in, with its own inside.
    const inner = nine.getAllByTestId("subsession-card");
    expect(inner).toHaveLength(1);
    expect(inner[0]!.getAttribute("data-level")).toBe("1");
    expect(
      within(inner[0]!)
        .getAllByTestId("row-title")
        .map((r) => r.textContent),
    ).toEqual(["child", "grandchild"]);
    expect(nine.getAllByTestId("row")).toHaveLength(4);
  });

  it("a task that is part of another is a card inside that task's card, to any depth", () => {
    const { onToggle } = renderCards(
      [
        s("block", { task: 2112, signal: "answer", priority: 8 }),
        s("deep", { task: 3000, signal: "info" }),
        s("alone", { task: 5, signal: "done" }),
      ],
      [],
      [
        [2053, null],
        [2112, 2053],
        [3000, 2112],
      ],
    );
    const top = screen.getAllByTestId("task-card").filter((c) => c.getAttribute("data-level") === "0");
    expect(top.map((c) => c.getAttribute("data-task"))).toEqual(["2053", "5"]);
    // The parent has no session of its own: its top is the task alone, and it speaks for what is inside.
    const goal = within(card("2053"));
    expect(goal.getAllByTestId("task-card-title")[0]!.textContent).toBe("Task 2053");
    expect(goal.getAllByTestId("task-card-standing")[0]!.textContent).toBe("1 needs you");
    expect(goal.getAllByTestId("task-card-meta")[0]!.textContent).toBe("2 sessions");
    const inner = goal.getAllByTestId("task-card");
    expect(inner.map((c) => [c.getAttribute("data-task"), c.getAttribute("data-level")])).toEqual([
      ["2112", "1"],
      ["3000", "2"],
    ]);
    expect(within(inner[0]!).getAllByTestId("row-title")).toHaveLength(2);
    fireEvent.click(goal.getAllByTestId("task-card-header")[0]!);
    expect(onToggle).toHaveBeenCalledWith("task:2053");
  });

  it("a collapsed parent card hides the cards inside it", () => {
    renderCards(
      [s("block", { task: 2112, signal: "info" })],
      ["task:2053"],
      [
        [2053, null],
        [2112, 2053],
      ],
    );
    expect(screen.getAllByTestId("task-card").map((c) => c.getAttribute("data-task"))).toEqual(["2053"]);
    expect(screen.getByTestId("task-card-standing").textContent).toBe("1 to read");
  });

  it("the card on now is marked, and a card coming up says when and that its ask waits", () => {
    const groups = buildTaskGroups(
      [s("on", { task: 1, signal: "info" }), s("soon", { task: 2, signal: "answer", priority: 6 })].map(ws),
      {
        idleDecayWindowMs: 0,
        sortMode: "attention",
        now: "2026-12-01T14:00:00",
        tasks: new Map([
          [1, { title: "Block 2", progress: null, startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
          [2, { title: "Block 3", progress: null, startDate: "2026-12-01T15:30", dueDate: "2026-12-01T17:00" }],
        ]),
        isCollapsed: () => false,
        areSubsessionsHidden: () => false,
      },
    );
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={() => {}} />);
    const mark = (task: string) => within(card(task)).getByTestId("task-card-slot");
    expect([mark("1").getAttribute("data-slot"), mark("1").textContent]).toEqual(["now", "now"]);
    expect([mark("2").getAttribute("data-slot"), mark("2").textContent]).toEqual(["upcoming", "at 15:30"]);
    expect(within(card("2")).getByTestId("task-card-standing").textContent).toBe("1 waits");
    expect(within(card("1")).getByTestId("task-card-standing").textContent).toBe("1 to read");
  });

  it("the main session's toggle hides what is under it", () => {
    const { onToggle } = renderCards(
      [
        s("main", { task: 9, created_at: "2026-01-01T00:00:00Z" }),
        s("other", { task: 9, created_at: "2026-01-02T00:00:00Z", signal: "info" }),
      ],
      ["task:9"],
    );
    const nine = within(card("9"));
    expect(nine.getAllByTestId("row")).toHaveLength(1);
    const toggle = nine.getByTestId("toggle");
    expect(toggle.getAttribute("data-hidden")).toBe("true");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith("task:9");
  });

  it("the No task card has no main session and its top only folds it", () => {
    const { onToggle } = renderCards([s("free", { signal: "done" })]);
    const none = within(card("none"));
    expect(none.getByTestId("row").getAttribute("data-main")).toBeNull();
    fireEvent.click(none.getByTestId("task-card-header"));
    expect(onToggle).toHaveBeenCalledWith("__no_task__");
  });
});
