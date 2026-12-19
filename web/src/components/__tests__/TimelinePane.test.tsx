// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimelinePane } from "../TimelinePane";
import * as api from "../../lib/api";
vi.mock("../../lib/api", () => ({
  getPlannerTimeline: vi.fn(),
  getTaskUtility: vi.fn(async () => null),
  setPlannerTaskStatus: vi.fn(),
  getActivityReplay: vi.fn(async () => null),
  getActivityTotals: vi.fn(async () => null),
}));
// The replay has its own test; here it would add its buttons to the counts.
vi.mock("../ReplaySection", () => ({ ReplaySection: () => <div data-testid="replay-view" /> }));
const get = vi.mocked(api.getPlannerTimeline);
const mark = vi.mocked(api.setPlannerTaskStatus);
const snapshot = {
  tasks: [
    {
      id: "a",
      number: 42,
      title: "Synthetic review",
      status: "open" as const,
      startDate: "2026-10-26T14:00",
      dueDate: "2026-10-26T15:00",
      priority: null,
    },
  ],
  timeZone: "America/Los_Angeles",
  fetchedAt: "2026-10-26T20:30:00Z",
  truncated: false,
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-26T20:30:00Z"));
  get.mockReset();
  mark.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

it("shows loading, timezone, now and timed work without a write control", async () => {
  get.mockResolvedValue(snapshot);
  render(<TimelinePane />);
  expect(screen.getByText("Loading timeline...")).toBeTruthy();
  await flush();
  expect(screen.getByText("America/Los_Angeles")).toBeTruthy();
  expect(screen.getByTestId("timeline-now").textContent).toContain("13:30");
  expect(screen.getByText("Synthetic review")).toBeTruthy();
  expect(screen.getByText("Now and next")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Mark/ })).toBeNull();
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  await act(async () => {
    vi.advanceTimersByTime(30 * 60 * 1000);
  });
  expect(screen.getByTestId("timeline-now").textContent).toContain("14:00");
  expect(screen.getByTestId("timeline-task-42").firstElementChild!.className).toContain("bg-brand-400");
});

it("retains stale data on failure and recovers automatically", async () => {
  get
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ ...snapshot, tasks: [] });
  render(<TimelinePane />);
  await flush();
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByText(/Stale/)).toBeTruthy();
  expect(screen.getByText("Synthetic review")).toBeTruthy();
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.queryByText(/Stale/)).toBeNull();
  expect(screen.getByText("No scheduled work")).toBeTruthy();
});

it("distinguishes unavailable from empty and marks incomplete snapshots", async () => {
  get.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...snapshot, truncated: true });
  render(<TimelinePane />);
  await flush();
  expect(screen.getByText("Timeline unavailable")).toBeTruthy();
  expect(screen.queryByText("No scheduled work")).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(screen.getByText("Schedule incomplete")).toBeTruthy();
});

it("does not overlap reads and aborts on unmount", async () => {
  let finish!: (value: typeof snapshot) => void;
  get.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<TimelinePane />);
  await act(async () => {
    vi.advanceTimersByTime(10_000);
    window.dispatchEvent(new Event("focus"));
  });
  expect(get).toHaveBeenCalledTimes(1);
  const signal = get.mock.calls[0]![0]!;
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish(snapshot);
  });
  expect(get).toHaveBeenCalledTimes(1);
});

it("aborts an upstream wait at the client deadline before unmount", async () => {
  get.mockImplementation(() => new Promise(() => {}));
  render(<TimelinePane />);
  const signal = get.mock.calls[0]![0]!;
  await act(async () => {
    vi.advanceTimersByTime(14_999);
  });
  expect(signal.aborted).toBe(false);
  await act(async () => {
    vi.advanceTimersByTime(1);
  });
  expect(signal.aborted).toBe(true);
});

// Viktor, 6 Dec 2026: "if they have subtassk it should be expandable to them and it should also be more clear what
// exactly is running right now.. from the tasks and subtassk.. and how long.. and how long is left", and on the
// redraw: "i still don't see it as showing proper hierarchy jsut like the left panel is planned to? e.g. sbutassks
// with potentially further subtaskss..".
it("tasks nest under the tasks above them, open down to what runs now, with time in and time left", async () => {
  const opened: unknown[] = [];
  const listen = (e: Event) => opened.push((e as CustomEvent).detail.sessionId);
  window.addEventListener("aoe-open-session", listen);
  const base = snapshot.tasks[0]!;
  const part = { ...base, startDate: null, dueDate: null };
  get.mockResolvedValue({
    ...snapshot,
    tasks: [
      // 13:00 to 15:00 there; now is 13:30.
      { ...base, startDate: "2026-10-26T13:00", parent: 40 },
      { ...part, id: "b", number: 43, title: "A part", parent: 42, progress: 50 },
      { ...part, id: "c", number: 44, title: "A part of a part", parent: 43 },
      { ...base, id: "e", number: 46, title: "Later", startDate: "2026-10-26T16:00", dueDate: "2026-10-26T17:00" },
      { ...part, id: "f", number: 47, title: "Inside later", parent: 46 },
      { ...part, id: "g", number: 48, title: "Nobody on it", type: "worker" as const },
    ],
    linked: [
      { ...part, id: "r", number: 40, title: "The block above", status: "done" },
      { ...part, id: "s", number: 41, title: "A sibling", parent: 40, status: "done" },
      { ...part, id: "d", number: 45, title: "A done part", parent: 42, status: "done" },
    ],
  });
  const sessions = [
    { id: "8c9235711bc24df2", title: "Control", status: "Idle", task: 42, created_at: "2026-10-26T20:00:00Z" },
    { id: "57871537aaaaaaaa", title: "Worker", status: "Running", task: 44, created_at: "2026-10-26T20:05:00Z" },
  ];
  render(<TimelinePane sessions={sessions as never} openSessionId="8c9235711bc24df2" />);
  await flush();

  // Three levels: the block above, the task on now inside it, its parts inside that.
  const top = screen.getByTestId("timeline-task-40");
  const on = screen.getByTestId("timeline-task-42");
  expect(top.contains(on)).toBe(true);
  // Viktor, 7 Dec 2026: background (worker) parts fold into one row, done parts into another.
  expect(screen.queryByTestId("timeline-task-43")).toBeNull();
  expect(screen.queryByText("A sibling")).toBeNull();
  const fold = (id: string) => within(screen.getByTestId(`timeline-fold-${id}`)).getAllByRole("button")[0]!;
  expect(fold("42:workers").textContent).toBe("1 background task · 1 working");
  act(() => fold("42:workers").click());
  expect(on.contains(screen.getByTestId("timeline-task-43"))).toBe(true);
  act(() => fold("40:done").click());
  expect(screen.getByText("A sibling")).toBeTruthy();
  expect(on.textContent).toContain("30m in");
  expect(on.textContent).toContain("1h 30m left");
  expect(on.textContent).toContain("1 working");
  expect(on.textContent).toContain("here");
  expect(on.textContent).toContain("1 of 2 done");
  // 50% and 100% over two parts.
  expect(on.textContent).toContain("75%");
  act(() => fold("42:done").click());
  expect(screen.getByText("A done part")).toBeTruthy();
  expect(screen.queryByText("A part of a part")).toBeNull();
  expect(screen.queryByText("Inside later")).toBeNull();
  expect(screen.getByTestId("timeline-task-46").textContent).toContain("in 2h 30m");
  // Completion on every row, at every depth: a part with no figure and no parts is 0, a done one 100.
  expect(screen.getByTestId("timeline-task-46").textContent).toContain("0%");
  expect(screen.getByTestId("timeline-task-45").textContent).toContain("100%");
  const row = (n: number) => screen.getByTestId(`timeline-task-${n}`).firstElementChild as HTMLElement;
  expect(row(40).querySelector("a")?.textContent).toContain("#40 · 100% · done");
  expect(row(43).querySelector("a")?.textContent).toContain("#43 · 50% · open");
  expect(row(43).textContent!.startsWith("A part")).toBe(true);
  expect(row(43).innerHTML).not.toContain("line-clamp");
  expect(within(row(42)).getByTestId("task-window-bar").textContent).toBe("1h 30m left");
  expect(within(row(42)).getByTestId("task-ring").getAttribute("data-running")).toBe("true");

  // Any depth: the part opens to its own part, which is where the agent runs.
  act(() => screen.getByRole("button", { name: "Show #43 and its subtasks" }).click());
  act(() => fold("43:workers").click());
  const deep = screen.getByTestId("timeline-task-44");
  expect(screen.getByTestId("timeline-task-43").contains(deep)).toBe(true);
  // Where the agent runs, its ring is green.
  expect(within(deep).getByTestId("task-ring").getAttribute("data-running")).toBe("true");
  expect(deep.textContent).toContain("0%");
  expect(deep.textContent).not.toContain("left");
  act(() => screen.getByRole("button", { name: "Hide #42 and its subtasks" }).click());
  expect(screen.queryByText("A part")).toBeNull();

  // #2410, 7 Dec 2026: a worker nobody works on, with no slot of his coming, is flagged.
  expect(row(48).textContent).toContain("orphan");
  expect(row(46).textContent).not.toContain("orphan");

  act(() => screen.getByRole("link", { name: "Synthetic review" }).click());
  await flush();

  expect(opened).toEqual(["8c9235711bc24df2"]);
  window.removeEventListener("aoe-open-session", listen);
});

// Viktor, 7 Dec 2026, on the Timeline: "it should allow me to mark what ive done already".
it("he marks a task done or missed in one tap, and it is written to the planner", async () => {
  const base = snapshot.tasks[0]!;
  // Now is 13:30 there: #42 is on now from 13:00, #50 ended at 13:00.
  const on = { ...base, startDate: "2026-10-26T13:00" };
  const ended = {
    ...base,
    id: "h",
    number: 50,
    title: "Ended",
    startDate: "2026-10-26T12:00",
    dueDate: "2026-10-26T13:00",
  };
  const state = { ...snapshot, canMark: true, tasks: [on, ended] };
  get.mockResolvedValue(state);
  mark.mockResolvedValue(true);
  const { rerender } = render(<TimelinePane readOnly />);
  await flush();
  expect(screen.queryAllByRole("button", { name: /^Mark #/ })).toHaveLength(0);
  rerender(<TimelinePane readOnly={false} />);
  await flush();
  const row = (n: number) => screen.getByTestId(`timeline-task-${n}`);
  // No place here: nothing wraps another task's window.
  expect(screen.queryByTestId("timeline-place")).toBeNull();
  // Missed is offered only once the window has ended.
  expect(within(row(42)).queryByRole("button", { name: "Mark #42 missed" })).toBeNull();

  get.mockResolvedValue({ ...state, tasks: [ended], linked: [{ ...on, status: "done" }] });
  await act(async () => screen.getByRole("button", { name: "Mark #42 done" }).click());
  expect(mark).toHaveBeenLastCalledWith(42, "done");
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId("timeline-task-42")).toBeNull();
  const line = screen.getByTestId("timeline-mark");
  expect(line.textContent).toContain("#42 done");

  // Undo writes back the state it had.
  get.mockResolvedValue(state);
  await act(async () => within(line).getByRole("button", { name: "Undo" }).click());
  expect(mark).toHaveBeenLastCalledWith(42, "open");
  expect(row(42)).toBeTruthy();
  expect(screen.queryByTestId("timeline-mark")).toBeNull();

  // A mark the planner refuses changes nothing and says so.
  mark.mockResolvedValue(false);
  await act(async () => screen.getByRole("button", { name: "Mark #50 missed" }).click());
  expect(mark).toHaveBeenLastCalledWith(50, "missed");
  expect(screen.getByTestId("timeline-mark").textContent).toBe("#50 not saved");
  expect(screen.getByRole("button", { name: "Mark #50 missed" })).toBeTruthy();

  mark.mockResolvedValue(true);
  get.mockResolvedValue({ ...state, tasks: [on, { ...ended, status: "missed" as const }] });
  await act(async () => screen.getByRole("button", { name: "Mark #50 missed" }).click());
  expect(screen.queryByRole("button", { name: "Mark #50 missed" })).toBeNull();
  // The line goes after ten seconds.
  await act(async () => {
    vi.advanceTimersByTime(10_000);
  });
  expect(screen.queryByTestId("timeline-mark")).toBeNull();
});

// Viktor, 6 Dec 2026: "i think criteria should be vissible either upon expansion or hoever.." and "as well as other
// task information".
it("an open task shows its done criteria, and the rest of the task on a tap or on hover", async () => {
  const base = snapshot.tasks[0]!;
  get.mockResolvedValue({
    ...snapshot,
    tasks: [
      {
        ...base,
        startDate: "2026-10-26T13:00",
        progress: 20,
        doneWhen: "the review is sent.",
        description: "Done when: the review is sent.\n\nRead the notes first.",
      },
      {
        ...base,
        id: "e",
        number: 46,
        title: "Later",
        startDate: "2026-10-26T16:00",
        dueDate: "2026-10-26T17:00",
        doneWhen: "it is later.",
      },
    ],
  });
  const sessions = [
    { id: "8c9235711bc24df2", title: "Control", status: "Idle", task: 42, created_at: "2026-10-26T20:00:00Z" },
  ];
  render(<TimelinePane sessions={sessions as never} />);
  await flush();
  // The task on now is open: its criteria show; a closed task shows them only on hover.
  const details = screen.getByTestId("timeline-task-details-42");
  expect(details.textContent).toBe("Done when: the review is sent.");
  expect(screen.queryByTestId("timeline-task-details-46")).toBeNull();
  // Hovering a name shows its card, open or not, its description cut short.
  const card = (n: number) => {
    const row = screen.getByTestId(`timeline-task-${n}`).firstElementChild!;
    const title = within(row as HTMLElement).getByRole("link");
    fireEvent.mouseEnter(title);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const shown = within(row as HTMLElement).getByTestId("task-hover-card");
    fireEvent.mouseLeave(title);
    return shown;
  };
  expect(card(42).textContent).toBe(
    "42Synthetic review20% doneDone when the review is sent.13:00 to 15:00\n20% done · 30m in · 1h 30m left\nMain session: ControlRead the notes first.Open details",
  );
  expect(card(46).textContent).toContain("Done when it is later.");
  expect(details.querySelector("span")!.className).toContain("line-clamp-2");
  act(() => details.click());
  expect(details.textContent).toContain("Main session: Control");
  // Viktor, 6 Dec 2026: "the descriptions are way too long". The description is read on hover only.
  expect(details.textContent).not.toContain("Read the notes first.");
  act(() => screen.getByRole("button", { name: "Show #46" }).click());
  expect(screen.getByTestId("timeline-task-details-46").textContent).toBe("Done when: it is later.");
});

it("the replay is one tap away at the top and loads only when chosen", async () => {
  get.mockResolvedValue(snapshot);
  localStorage.removeItem("aoe.timeline.view");
  render(<TimelinePane />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByTestId("replay-view")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "replay" }));
  expect(screen.getByTestId("replay-view")).toBeTruthy();
  expect(localStorage.getItem("aoe.timeline.view")).toBe("replay");
  localStorage.removeItem("aoe.timeline.view");
});

// Viktor, 19 Dec 2026, on #2991's log showing only Task created after its window moved: "also let's l;ook into why
// task log is not being filled and generlaly if task info is being properly updated.. might be a prompting issue right
// ther". A change recorded in the planner is the task's history.
it("the task log shows the planner's recorded changes with who made them and why", async () => {
  const changedAt = "2026-12-19T00:35:00.513Z";
  const task = {
    ...snapshot.tasks[0]!,
    createdAt: "2026-12-18T22:55:19.877Z",
    changes: [{ at: changedAt, what: "Block 2 moved to 01:45-02:30", why: "Block 1 ran long", madeBy: "owner" }],
  };
  get.mockResolvedValue({ ...snapshot, tasks: [task] });
  render(<TimelinePane />);
  await flush();
  const title = screen.getByRole("link", { name: task.title });
  fireEvent.mouseEnter(title);
  act(() => vi.advanceTimersByTime(300));
  fireEvent.click(screen.getByRole("button", { name: "Open details" }));
  await flush();
  const info = within(screen.getByTestId("task-info"));
  const change = info.getByText(/Plan changed by owner · Block 2 moved to 01:45-02:30 Block 1 ran long/);
  expect(change.parentElement?.querySelector("time")?.dateTime).toBe(changedAt);
  const items = screen.getByTestId("task-info").textContent!;
  expect(items.indexOf("Plan changed by owner")).toBeLessThan(items.indexOf("Task created"));
});

it("opens history without a session and returns through subtasks to the expanded Timeline row", async () => {
  const parent = {
    ...snapshot.tasks[0]!,
    description: "Evidence for review",
    progress: 45,
    progressAt: snapshot.fetchedAt,
    notes: {
      html: "",
      details: "",
      entries: [{ at: snapshot.fetchedAt, agent: "Agent", update: "Checked copy", why: "Updated criteria" }],
    },
  };
  get.mockResolvedValue({
    ...snapshot,
    tasks: [parent, { ...parent, id: "child", number: 43, parent: 42, title: "Copy review" }],
  });
  render(<TimelinePane />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: /Show #42/ }));
  const title = screen.getByRole("link", { name: parent.title });
  fireEvent.mouseEnter(title);
  act(() => vi.advanceTimersByTime(300));
  const action = screen.getByRole("button", { name: "Open details" });
  fireEvent.mouseLeave(title);
  fireEvent.mouseEnter(action);
  act(() => vi.advanceTimersByTime(300));
  expect(action.isConnected).toBe(true);
  fireEvent.click(action);
  await flush();
  expect(get).toHaveBeenLastCalledWith(expect.any(AbortSignal), 42);
  const info = within(screen.getByTestId("task-info"));
  expect(info.getByText("Evidence for review")).toBeTruthy();
  expect(info.getByText(/Checked copy Updated criteria/).parentElement?.querySelector("time")?.dateTime).toBe(
    snapshot.fetchedAt,
  );
  expect(info.getByText("Progress reported at 45%")).toBeTruthy();
  screen.getByTestId("task-info").scrollTop = 137;
  fireEvent.click(info.getByRole("link", { name: /Copy review/ }));
  await flush();
  expect(screen.getByRole("heading", { name: "Copy review" })).toBeTruthy();
  const parentLink = screen.getByText("← #42");
  fireEvent.mouseEnter(parentLink);
  act(() => vi.advanceTimersByTime(300));
  const preview = screen.getByRole("button", { name: "Open details" });
  act(() => preview.focus());
  fireEvent.keyDown(preview, { key: "Escape" });
  expect(screen.queryByTestId("task-hover-card")).toBeNull();
  expect(document.activeElement).toBe(parentLink);
  fireEvent.keyDown(parentLink, { key: "Escape" });
  await flush();
  const restored = screen.getByTestId("task-info");
  expect(restored.scrollTop).toBe(137);
  expect(document.activeElement).toBe(within(restored).getByRole("link", { name: /Copy review/ }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(title);
  expect(screen.getByRole("link", { name: "Copy review" })).toBeTruthy();
  expect(mark).not.toHaveBeenCalled();
});

it("shared task links open a unique live owner and never guess between independent sessions", async () => {
  const opened: string[] = [];
  const listener = (e: Event) => opened.push((e as CustomEvent).detail.sessionId);
  window.addEventListener("aoe-open-session", listener);
  try {
    const base = { ...snapshot.tasks[0]!, number: 2801, title: "Block", description: "Work in this block: #2813" };
    const child = { ...base, id: "b", number: 2813, title: "Build chat", description: "" };
    const nested = { ...child, number: 2814, parent: 2813, title: "Verify chat", id: "c" };
    get.mockResolvedValue({ ...snapshot, tasks: [base, child, nested] });
    const parent = { id: "parent01", title: "Plan", task: 2801, created_at: "2026-10-25" };
    const owner = { ...parent, id: "686cce84a1234567", title: "Chat", task: 2813 };
    const sessions = [
      parent,
      owner,
      { ...owner, id: "verifier", task: 2814 },
      { ...owner, id: "nested01", parent_session_id: owner.id },
      { ...owner, id: "archived", archived_at: "2026-10-25" },
    ];
    const { rerender } = render(<TimelinePane sessions={sessions as never} openSessionId={parent.id} />);
    await flush();
    fireEvent.click(screen.getByRole("link", { name: "Build chat" }));
    await flush();
    expect(opened).toEqual([owner.id]);
    rerender(<TimelinePane sessions={sessions as never} openSessionId={owner.id} />);
    fireEvent.click(screen.getByRole("link", { name: /Verify chat/ }));
    await flush();
    // Back can beat the router committing the child selection.
    fireEvent.click(screen.getByText("← #2813"));
    await flush();
    rerender(<TimelinePane sessions={sessions as never} openSessionId={owner.id} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to Timeline" }));
    expect(opened).toEqual([owner.id, "verifier", owner.id, parent.id]);
    opened.length = 0;
    rerender(<TimelinePane sessions={[...sessions, { ...owner, id: "686cce84f8d14563" }] as never} />);
    await flush();
    fireEvent.click(screen.getByRole("link", { name: "Build chat" }));
    await flush();
    expect(opened).toEqual([]);
    const choose = screen.getByRole("button", { name: "2 sessions" });
    fireEvent.click(choose);
    const dialog = screen.getByRole("dialog", { name: "Command palette" });
    expect(
      within(dialog)
        .getAllByRole("option")
        .map((el) => el.textContent),
    ).toEqual(["686cce84a · Chat", "686cce84f · Chat"]);
    fireEvent.keyDown(within(dialog).getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "Build chat" })).toBeTruthy();
    expect(opened).toEqual([]);
    fireEvent.click(choose);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "686cce84f8d14563" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByText("686cce84f · Chat"));
    await flush();
    expect(opened).toEqual(["686cce84f8d14563"]);
  } finally {
    window.removeEventListener("aoe-open-session", listener);
  }
});
