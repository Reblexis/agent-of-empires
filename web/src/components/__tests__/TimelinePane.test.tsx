// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimelinePane } from "../TimelinePane";
import * as api from "../../lib/api";
vi.mock("../../lib/api", () => ({ getPlannerTimeline: vi.fn() }));
// The replay has its own test; here it would add its buttons to the counts.
vi.mock("../ReplaySection", () => ({ ReplaySection: () => null }));
const get = vi.mocked(api.getPlannerTimeline);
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
  expect(screen.getByText("Upcoming")).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  await act(async () => {
    vi.advanceTimersByTime(30 * 60 * 1000);
  });
  expect(screen.getByTestId("timeline-now").textContent).toContain("14:00");
  expect(screen.getByText("Open now")).toBeTruthy();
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
// exactly is running right now.. from the tasks and subtassk.. and how long.. and how long is left".
it("a task expands to its subtasks, shows what runs now, for how long and how long is left", async () => {
  const opened: unknown[] = [];
  const listen = (e: Event) => opened.push((e as CustomEvent).detail.sessionId);
  window.addEventListener("aoe-open-session", listen);
  const base = snapshot.tasks[0]!;
  get.mockResolvedValue({
    ...snapshot,
    tasks: [
      // 13:00 to 15:00 there; now is 13:30.
      { ...base, startDate: "2026-10-26T13:00" },
      { ...base, id: "b", number: 43, title: "A part", parent: 42, startDate: null, dueDate: null, progress: 50 },
      { ...base, id: "c", number: 44, title: "A part of a part", parent: 43, startDate: null, dueDate: null },
      { ...base, id: "e", number: 46, title: "Later", startDate: "2026-10-26T16:00", dueDate: "2026-10-26T17:00" },
      { ...base, id: "f", number: 47, title: "Inside later", parent: 46, startDate: null, dueDate: null },
    ],
    linked: [{ ...base, id: "d", number: 45, title: "A done part", parent: 42, status: "done" }],
  });
  const sessions = [
    { id: "8c9235711bc24df2", title: "Control", status: "Idle", task: 42, created_at: "2026-10-26T20:00:00Z" },
    { id: "57871537aaaaaaaa", title: "Worker", status: "Running", task: 44, created_at: "2026-10-26T20:05:00Z" },
  ];
  render(<TimelinePane sessions={sessions as never} openSessionId="8c9235711bc24df2" />);
  await flush();

  // The task on now shows its parts at first; theirs and every other task's stay folded.
  const on = screen.getByTestId("timeline-task-42");
  expect(on.textContent).toContain("30m in");
  expect(on.textContent).toContain("1h 30m left");
  expect(on.textContent).toContain("1 working");
  expect(on.textContent).toContain("here");
  expect(on.textContent).toContain("1 of 2 done");
  // 50% and 100% over two parts.
  expect(on.textContent).toContain("75%");
  expect(screen.getByText("A part")).toBeTruthy();
  expect(screen.getByText("A done part")).toBeTruthy();
  expect(screen.queryByText("A part of a part")).toBeNull();
  expect(screen.queryByText("Inside later")).toBeNull();
  expect(screen.getByTestId("timeline-task-46").textContent).toContain("in 2h 30m");

  // Any depth: the part opens to its own part, which is where the agent runs.
  act(() => screen.getByRole("button", { name: "Show the subtasks of #43" }).click());
  const deep = screen.getByTestId("timeline-task-44");
  expect(deep.textContent).toContain("working");
  expect(deep.textContent).not.toContain("left");
  act(() => screen.getByRole("button", { name: "Show the subtasks of #46" }).click());
  expect(screen.getByText("Inside later")).toBeTruthy();
  act(() => screen.getByRole("button", { name: "Hide the subtasks of #42" }).click());
  expect(screen.queryByText("A part")).toBeNull();

  // A name opens the task's main session; a task without one is no button.
  act(() => screen.getByRole("button", { name: "Synthetic review" }).click());
  expect(opened).toEqual(["8c9235711bc24df2"]);
  expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  window.removeEventListener("aoe-open-session", listen);
});
