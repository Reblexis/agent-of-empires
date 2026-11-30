// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { TaskCardList } from "../sidebar/TaskCardList";
import type { ListContext } from "../sidebar/GroupLists";
import { buildTaskGroups } from "../../lib/sidebarGroups";
import { standingSummary } from "../../lib/sessionSignal";
import type { SessionResponse, Workspace } from "../../lib/types";

vi.mock("../sidebar/SessionRow", () => ({
  SessionRow: (p: { workspace: Workspace; inCard?: { task: number | null } }) => (
    <div data-testid="row" data-task={String(p.inCard?.task)}>
      {p.workspace.sessions[0]!.title}
    </div>
  ),
}));

afterEach(cleanup);

const s = (id: string, over: Partial<SessionResponse> = {}) =>
  ({ id, title: id, status: "Idle", priority: 0, group_path: "", ...over }) as SessionResponse;
const ws = (session: SessionResponse) =>
  ({ id: `ws-${session.id}`, sessions: [session], status: "idle" }) as unknown as Workspace;

function renderCards(sessions: SessionResponse[], collapsed: string[] = []) {
  const groups = buildTaskGroups(sessions.map(ws), {
    idleDecayWindowMs: 0,
    sortMode: "attention",
    tasks: new Map([
      [1976, { title: "Get Feedglade to a stable version by using it on your two channels", progress: 30 }],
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

  it("a session with subsessions is a card inside its task's card", () => {
    renderCards([
      s("parent", { task: 9, signal: "done" }),
      s("child", { parent_session_id: "parent", signal: "answer", priority: 4 }),
      s("single", { task: 9, signal: "info", priority: 1 }),
    ]);
    const inner = within(card("9")).getAllByTestId("subsession-card");
    expect(inner).toHaveLength(1);
    expect(
      within(inner[0]!)
        .getAllByTestId("row")
        .map((r) => r.textContent),
    ).toEqual(["parent", "child"]);
    expect(within(card("9")).getAllByTestId("row")).toHaveLength(3);
  });

  it("pressing a card's top hides its sessions", () => {
    const { onToggle } = renderCards([s("a", { task: 9, signal: "info" })], ["task:9"]);
    expect(within(card("9")).queryByTestId("row")).toBeNull();
    fireEvent.click(within(card("9")).getByTestId("task-card-header"));
    expect(onToggle).toHaveBeenCalledWith("task:9");
  });
});
