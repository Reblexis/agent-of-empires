// @vitest-environment jsdom

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { TaskCardList } from "../sidebar/TaskCardList";
import type { ListContext } from "../sidebar/GroupLists";
import { buildTaskGroups } from "../../lib/sidebarGroups";
import { standingSummary } from "../../lib/sessionSignal";
import { doneSentence, taskTimeLine, windowMinutes } from "../../lib/sessionTask";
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
/** Rests the pointer on a task row until its hover card shows. */
function hoverCard(top: HTMLElement): HTMLElement {
  vi.useFakeTimers();
  fireEvent.mouseEnter(top);
  act(() => {
    vi.advanceTimersByTime(300);
  });
  vi.useRealTimers();
  return within(top).getByTestId("task-hover-card");
}
/** Opens a task row that has nothing under it: it starts closed. */
const openLeaf = (task: string) => fireEvent.click(within(card(task)).getByTestId("task-card-number"));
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
  it("a task is a row with its number, standing, full title, progress and its sessions", () => {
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
    openLeaf("1976");
    expect(feedglade.getByTestId("task-card-standing").textContent).toBe("1 to read");
    expect(feedglade.getByTestId("task-card-meta").textContent).toBe("30%");
    expect(feedglade.getAllByTestId("row")).toHaveLength(2);
    expect(feedglade.getAllByTestId("row")[0]!.getAttribute("data-task")).toBe("1976");
    // A task the planner does not know shows its number, and no percent.
    openLeaf("7");
    const unknown = within(card("7"));
    expect(unknown.queryByTestId("task-card-title")).toBeNull();
    expect(unknown.queryByTestId("task-card-meta")).toBeNull();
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
    openLeaf("9");
    expect(nine.getByTestId("task-card-standing").textContent).toBe("1 needs you");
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

  it("a task that is part of another is a row under that task, to any depth", () => {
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
    fireEvent.click(goal.getAllByTestId("task-card-number")[0]!);
    expect(goal.getAllByTestId("task-card-standing")[0]!.textContent).toBe("1 needs you");
    const inner = goal.getAllByTestId("task-card");
    expect(inner.map((c) => [c.getAttribute("data-task"), c.getAttribute("data-level")])).toEqual([
      ["2112", "1"],
      ["3000", "2"],
    ]);
    expect(within(inner[0]!).getAllByTestId("row-title")).toHaveLength(2);
    fireEvent.click(goal.getAllByTestId("task-card-toggle")[0]!);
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
    // Folded, where it stands is the ring alone: nothing inside needs an answer, so no red mark.
    expect(screen.queryByTestId("task-card-standing")).toBeNull();
    expect(screen.getByTestId("task-ring").getAttribute("data-needs-you")).toBeNull();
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
    openLeaf("1");
    openLeaf("2");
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
    const toggle = nine.getByTestId("task-card-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledWith("task:9");
  });

  it("a task number shows notes without criteria even when the branch is folded", () => {
    const groups = buildTaskGroups(
      [s("a", { task: 1 }), s("b", { task: 1, parent_session_id: "a" }), s("c", { task: 2 })].map(ws),
      {
        idleDecayWindowMs: 0,
        sortMode: "attention",
        tasks: new Map(
          [1, 2].map((n) => [n, { title: "Example", progress: 100, done: true, description: "Notes only" }]),
        ),
        isCollapsed: () => true,
        areSubsessionsHidden: () => false,
      },
    );
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    const toggle = vi.fn();
    render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={toggle} />);
    for (const id of ["1", "2"]) {
      const row = within(card(id));
      fireEvent.click(row.getByRole("button", { name: "Task details #" + id }));
      expect(row.getByTestId("task-card-details").textContent).toContain("Notes only");
      expect(row.getAllByTestId("row")).toHaveLength(1);
    }
    expect(toggle).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("task-card-toggle")).toHaveLength(1);
  });

  it("the No task card has no main session and its top only folds it", () => {
    const { onToggle } = renderCards([s("free", { signal: "done" })]);
    const none = within(card("none"));
    expect(none.getByTestId("row").getAttribute("data-main")).toBeNull();
    fireEvent.click(none.getByTestId("task-card-toggle"));
    expect(onToggle).toHaveBeenCalledWith("__no_task__");
  });
});

describe("Viktor 6 Dec: the hierarchy is not communicated, time takes too much space", () => {
  it("a nested controller takes the active slot while a worker with children stays a worker", () => {
    const window = { startDate: "2026-01-01T10:00", dueDate: "2026-01-01T12:00", timeIn: 30, windowMinutes: 120 };
    const tasks = new Map([
      [1, { ...window, title: "Outer", progress: 10, type: "controller", mainId: "outer" }],
      [2, { ...window, title: "Middle", progress: 100, type: "worker", mainId: "middle", parent: 1 }],
      [
        3,
        {
          ...window,
          title: "Inner",
          progress: 30,
          type: "controller",
          mainId: "inner",
          parent: 2,
          startDate: "2026-01-01T10:30",
          dueDate: "2026-01-01T11:00",
        },
      ],
      [4, { title: "Other", progress: 100, done: true, parent: 3 }],
    ] as const);
    const sessions = [
      s("outer", { task: 1 }),
      s("middle", { task: 2 }),
      s("inner", { task: 3 }),
      s("other", { task: 4 }),
      s("helper", { task: 3, parent_session_id: "inner" }),
    ];
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    const list = (at: string) => (
      <TaskCardList
        ctx={ctx}
        groups={buildTaskGroups(sessions.map(ws), {
          tasks,
          now: "2026-01-01T" + at + ":00",
          idleDecayWindowMs: 0,
          sortMode: "attention",
          isCollapsed: () => false,
          areSubsessionsHidden: () => false,
        })}
        onToggleGroup={vi.fn()}
      />
    );
    const { rerender } = render(list("10:45"));
    const roleTask = (name: string) => screen.getByText(name).closest("section")?.dataset.task;
    expect(roleTask("Controller")).toBe("3");
    expect(roleTask("Worker")).toBe("2");
    expect(screen.getAllByTestId("task-window-bar")).toHaveLength(2);
    expect(screen.getByText("Open").closest("section")).toBe(card("2"));
    expect(screen.getByLabelText("Done").closest("section")).toBe(card("4"));
    expect(within(card("4")).queryByText(/Worker|Controller/)).toBeNull();
    rerender(list("11:30"));
    // After its slot the inner session still owns its helper, so it stays a controller beside the outer one (#3027).
    expect(screen.getAllByText("Controller").map((el) => el.closest("section")?.dataset.task)).toEqual(["1", "3"]);
    expect(roleTask("Worker")).toBe("2");
    expect(screen.getAllByTestId("task-window-bar")).toHaveLength(1);
    expect(screen.getByText(/11:00/).closest("section")).toBe(card("3"));
  });

  it("own time and clock time sit on the opened task's line of facts; percent stays on the right", () => {
    const groups = buildTaskGroups([s("block", { task: 2295, signal: "answer", priority: 7 })].map(ws), {
      idleDecayWindowMs: 0,
      sortMode: "attention",
      tasks: new Map([[2295, { title: "Block 2", progress: 29, ownMinutes: 11, timeIn: 15, windowMinutes: 90 }]]),
      isCollapsed: () => false,
      areSubsessionsHidden: () => false,
    });
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={() => {}} />);
    openLeaf("2295");
    const row = within(card("2295"));
    expect(row.getByTestId("task-card-meta").textContent).toBe("29%");
    expect(row.getByTestId("task-card-time").textContent).toBe("you 11m · 15m of 1h 30m");
  });
});

describe("taskTimeLine", () => {
  it("says own time, then clock time against the window, leaving out what is unknown", () => {
    const cases: [object, string][] = [
      [{ ownMinutes: 11, timeIn: 15, windowMinutes: 90 }, "you 11m · 15m of 1h 30m"],
      [{ ownMinutes: 86 }, "you 1h 26m"],
      [{ ownMinutes: 0, timeIn: 0, windowMinutes: 60 }, "you 0m · 0m of 1h 00m"],
      // A task whose window has not come yet has no clock time.
      [{ ownMinutes: 0, windowMinutes: 90 }, "you 0m"],
      [{}, ""],
    ];
    for (const [t, want] of cases) expect(taskTimeLine(t), JSON.stringify(t)).toBe(want);
  });
});

describe("Viktor 6 Dec: criteria and other task information visible upon expansion or hover", () => {
  const info = {
    title: "Block 2",
    progress: 29,
    startDate: "2026-12-06T14:45",
    dueDate: "2026-12-06T16:15",
    doneWhen: "every asked change is built and checked.",
    description: "Done when: every asked change is built and checked.\n\nChildren are the open ones.",
  };
  const draw = (collapsed: string[]) => {
    const groups = buildTaskGroups([s("block", { task: 2295, signal: "answer", title: "Block 2 main" })].map(ws), {
      idleDecayWindowMs: 0,
      sortMode: "attention",
      tasks: new Map([[2295, info]]),
      isCollapsed: (id) => collapsed.includes(id),
      areSubsessionsHidden: () => false,
    });
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={() => {}} />);
  };

  it("a session without subsessions has no arrow even with criteria or notes", () => {
    draw([]);
    const row = within(card("2295"));
    expect(row.queryByTestId("task-card-toggle")).toBeNull();
    expect(row.queryByTestId("task-card-done-when")).toBeNull();
    openLeaf("2295");
    expect(row.getByTestId("task-card-done-when").textContent).toBe(
      "Done when: every asked change is built and checked.",
    );
    const details = row.getByTestId("task-card-details").textContent!;
    expect(details).toContain("14:45 to 16:15");
    expect(details).toContain("Children are the open ones.");
    // The criteria are not repeated in the rest of the description.
    expect(details).not.toContain("Done when");
    openLeaf("2295");
    expect(row.queryByTestId("task-card-details")).toBeNull();
  });

  it("a folded row hides them, and hovering its name shows them", () => {
    draw(["task:2295"]);
    const row = within(card("2295"));
    expect(row.queryByTestId("task-card-done-when")).toBeNull();
    const hover = hoverCard(row.getByTestId("task-card-top")).textContent!;
    expect(hover).toContain("Done when every asked change is built and checked.");
    expect(hover).toContain("14:45 to 16:15");
  });
});

describe("Viktor 6 Dec live: a 1h 30m window read 2h 12m of 2h 12m", () => {
  it("the window is its length, not the time in plus the time left", () => {
    const cases: [string | null, string | null, number | null][] = [
      ["2026-12-06T14:45", "2026-12-06T16:15", 90],
      ["2026-12-06T23:30", "2026-12-07T00:15", 45],
      // A window without times of day has no clock length.
      ["2026-12-06", "2026-12-06", null],
      [null, "2026-12-06T16:15", null],
    ];
    for (const [start, due, want] of cases) expect(windowMinutes(start, due), `${start} ${due}`).toBe(want);
  });
});

describe("Viktor 6 Dec live: the descriptions are way too long", () => {
  it("a row shows only the first sentence of its done criteria; his quotes wait for more or hover", () => {
    const cases: [string, string][] = [
      [
        "in the Timeline a task expands to its parts; designed with Fable 5.2 and decided by you. Viktor, 6 Dec 2026: 'btw this subtasking'",
        "in the Timeline a task expands to its parts; designed with Fable 5.2 and decided by you.",
      ],
      [
        "you spent the hour and wrote down what came out. Sunday me time.",
        "you spent the hour and wrote down what came out.",
      ],
      // A dot inside a name or number does not end the sentence.
      ["vcihal.com/aoe shows 2.5 hours. Then more", "vcihal.com/aoe shows 2.5 hours."],
      ["no full stop at all", "no full stop at all"],
    ];
    for (const [text, want] of cases) expect(doneSentence(text), text).toBe(want);
  });
});

describe("Viktor 6 Dec on the redesign: the subtask text gets so squished", () => {
  it("a part keeps the full title and shows its number above", () => {
    renderCards(
      [
        s("block", { task: 2295, signal: "answer", priority: 7 }),
        s("part", { task: 2275, status: "Running", signal: null }),
      ],
      [],
      [
        [2295, null],
        [2275, 2295],
      ],
    );
    const top = within(card("2295")).getAllByTestId("task-card-top")[0]!;
    const part = within(card("2275")).getByTestId("task-card-top");

    expect(top.textContent).toContain("#2295");
    expect(part.textContent).toContain("#2275");
    expect(part.textContent!.startsWith("#2275")).toBe(true);
    expect(hoverCard(part).textContent!.startsWith("2275")).toBe(true);
    // Wrapped in full, never cut.
    expect(within(part).getByTestId("task-card-title").parentElement!.className).not.toContain("line-clamp");
    // The ring says the part runs and the block above needs him.
    expect(within(part).getAllByTestId("task-ring")[0]!.getAttribute("data-running")).toBe("true");
    expect(within(top).getAllByTestId("task-ring")[0]!.getAttribute("data-needs-you")).toBe("true");
  });

  it("the task on now shows how much of its window is gone and the time left under its title", () => {
    const groups = buildTaskGroups([s("on", { task: 1, signal: "info" })].map(ws), {
      idleDecayWindowMs: 0,
      sortMode: "attention",
      now: "2026-12-06T17:09:00",
      tasks: new Map([
        [
          1,
          {
            title: "Block 3",
            progress: null,
            startDate: "2026-12-06T16:45",
            dueDate: "2026-12-06T18:15",
            timeIn: 24,
            windowMinutes: 90,
          },
        ],
      ]),
      isCollapsed: () => false,
      areSubsessionsHidden: () => false,
    });
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    render(<TaskCardList ctx={ctx} groups={groups} onToggleGroup={() => {}} />);
    expect(within(card("1")).getByTestId("task-window-bar").textContent).toBe("1h 06m left");

    expect(card("1").className).not.toContain("bg-brand");
    expect(within(card("1")).getByTestId("task-card-row").className).not.toContain("bg-brand-400/10");
  });
});

describe("Viktor 19 Dec: which sessions are workers and which controllers (#3027)", () => {
  it("a worker's row sits under its owner, and every row says Controller or Worker", () => {
    const tasks = new Map([
      [1, { title: "Block", progress: null, type: "controller", mainId: "block" }],
      // The planner files Food under task 5; its owner session is on task 1, and the owner wins.
      [2, { title: "Food", progress: 90, type: "worker", mainId: "food", parent: 5 }],
      // Typed controller in the planner, but owned by the block and owning nobody: a worker.
      [3, { title: "Akash", progress: 100, done: true, finished: true, type: "controller", mainId: "akash" }],
      [4, { title: "Lone", progress: null, mainId: "lone" }],
      [5, { title: "Umbrella", progress: null }],
      // Owned by the block too, and the planner already files it inside the block's row, under Food: it stays there.
      [6, { title: "Shopping", progress: null, type: "worker", mainId: "shop", parent: 2 }],
    ] as const);
    const sessions = [
      s("block", { task: 1 }),
      s("food", { task: 2, parent_session_id: "block", status: "Running" }),
      s("akash", { task: 3, parent_session_id: "block" }),
      s("lone", { task: 4 }),
      s("shop", { task: 6, parent_session_id: "block" }),
    ];
    const ctx = { hasFilter: false, rowProps: (v: unknown) => v } as unknown as ListContext;
    render(
      <TaskCardList
        ctx={ctx}
        groups={buildTaskGroups(sessions.map(ws), {
          tasks,
          idleDecayWindowMs: 0,
          sortMode: "attention",
          isCollapsed: () => false,
          areSubsessionsHidden: () => false,
        })}
        onToggleGroup={vi.fn()}
      />,
    );
    const role = (id: string) => within(card(id)).queryAllByTestId("task-card-role")[0]?.dataset.role;
    const cases = [
      ["1", "Controller", undefined],
      ["2", "Worker", "1"],
      ["3", "Worker", "1"],
      ["4", undefined, undefined],
      ["6", "Worker", "2"],
    ] as const;
    for (const [id, expected, owner] of cases) {
      expect(role(id), id).toBe(expected);
      expect(card(id).parentElement?.closest("section")?.dataset.task, id).toBe(owner);
    }
    expect(screen.queryByText("Umbrella")).toBeNull();
    expect(screen.getAllByTestId("task-card-workers").map((el) => el.textContent)).toEqual([
      "3 workers · 1 running · 1 done",
    ]);
  });
});
