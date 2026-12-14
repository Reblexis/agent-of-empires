// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UtilityPane } from "../UtilityPane";
import * as api from "../../lib/api";
import type { SessionResponse } from "../../lib/types";
vi.mock("../../lib/api", () => ({ getPlannerTimeline: vi.fn(), getTaskUtility: vi.fn(), refreshTaskUtility: vi.fn() }));
const get = vi.mocked(api.getTaskUtility);
const refresh = vi.mocked(api.refreshTaskUtility);

const session = { id: "s1", task: 2330, parent_session_id: null } as unknown as SessionResponse;
const terms = ["Fears[2027-01-01]", "feedglade-3:Activated accounts, last 30 days[2027-01-01]"];
const snapshot = {
  utility: {
    terms: [
      {
        instance: "https://telarchy.fleet.vcihal.com",
        workspace: "ef0b39e6-dedb-4636-942c-cd7ea8de75df",
        metric: "Fears",
        date: "2027-01-01",
        weight: 90,
        inverse: true,
      },
      {
        instance: "https://telarchy.com",
        workspace: "feedglade-3",
        metric: "Activated accounts, last 30 days",
        date: "2027-01-01",
        weight: 10,
      },
    ],
    divisor: 800,
    pricedBy: { number: 638 },
  },
  terms,
  estimate: { at: "2026-12-06T20:00:00Z", session: "s1", terms, stop: [600, 7], finish: [592, 9] },
  asked: { at: "2026-12-06T19:58:00Z", session: "s1", terms },
  next_at: "2026-12-07T08:00:00Z",
  can_refresh: true,
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-06T23:00:00Z"));
  get.mockReset();
  refresh.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

// Viktor, 6 Dec 2026: "last refreshhed time shown there and then also next refresh time ... there should be also
// manual refresh optino ofc.. wchih asks the agent to refresh when clicked".
it("shows the formula, both totals, the last and next refresh, and Refresh asks the main session", async () => {
  get.mockResolvedValue(snapshot);
  refresh.mockResolvedValue(true);
  render(<UtilityPane session={session} sessions={[session]} readOnly={false} />);
  await flush();
  expect(get).toHaveBeenCalledWith(2330, expect.anything());
  for (const text of ["Fears[2027-01-01]", "feedglade-3:Activated accounts, last 30 days[2027-01-01]", "Stop now"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  // (90 × 400 + 10 × 7) / 800 and (90 × 408 + 10 × 9) / 800
  expect(screen.getByText("45.09")).toBeTruthy();
  expect(screen.getByText(/Refreshed 3h ago/)).toBeTruthy();
  expect(screen.getByText(/^Next /)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await flush();
  expect(refresh).toHaveBeenCalledWith(2330);
});

it("has no Refresh in read-only mode, w for a weight not set, and says when the task has no utility", async () => {
  const unweighted = {
    ...snapshot,
    utility: {
      ...snapshot.utility,
      terms: [snapshot.utility.terms[0]!, { ...snapshot.utility.terms[1]!, weight: null }],
    },
  };
  get.mockResolvedValue(unweighted);
  render(<UtilityPane session={session} sessions={[session]} readOnly />);
  await flush();
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(screen.getAllByText("w").length).toBeGreaterThan(0);
  cleanup();
  get.mockResolvedValue({ ...snapshot, utility: null });
  render(<UtilityPane session={session} sessions={[session]} readOnly={false} />);
  await flush();
  expect(screen.getByText("#2330 has no utility.")).toBeTruthy();
});

it("Task info shows the full inherited forecast and follows references without changing session", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const t = {
    id: "a",
    number: 2330,
    title: "Block 2",
    status: "open",
    startDate: null,
    dueDate: null,
    priority: null,
    description: "Done when the window ends. Work in this block: #23.\n\nSee #23.",
  };
  vi.mocked(api.getPlannerTimeline).mockResolvedValue({
    tasks: [t, { ...t, id: "b", number: 23, title: "Linked", description: "" }],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  } as Awaited<ReturnType<typeof api.getPlannerTimeline>>);
  get.mockResolvedValue({ ...snapshot, source: 23 });
  const { rerender } = render(<TaskInfoPane session={session} sessions={[session]} readOnly={false} />);
  await flush();
  expect(screen.getByText(/Inherited from/)).toBeTruthy();
  expect(screen.getByRole("img", { name: /Utility if/ })).toBeTruthy();
  expect(screen.getByText("45.09")).toBeTruthy();
  expect(screen.getByText(/600 →/)).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: /Linked/ }));
  await flush();
  expect(get).toHaveBeenLastCalledWith(23, expect.anything());
  expect(screen.getByRole("heading", { name: "Linked" })).toBeTruthy();
  rerender(<TaskInfoPane session={null} sessions={[]} readOnly />);
  expect(screen.queryByText("45.09")).toBeNull();
  expect(screen.getByText("No task assigned")).toBeTruthy();
});

it("switching away and back never replays stale HTML or log entries while loading", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.getPlannerTimeline>>>();
  const response = (update: string) => ({
    tasks: [
      {
        id: "a",
        number: 2330,
        title: "Draft",
        description: "See #23",
        status: "open" as const,
        startDate: null,
        dueDate: null,
        priority: null,
        notes: {
          html: "<b>" + update + "</b>",
          details: "",
          entries: [{ at: "2026-12-06T21:00:00Z", agent: "Codex", update, why: "Review" }],
        },
      },
    ],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  });
  vi.mocked(api.getPlannerTimeline)
    .mockResolvedValueOnce(response("Old"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(response("New"));
  render(<TaskInfoPane session={session} sessions={[session]} readOnly />);
  await flush();
  expect(screen.getByText(/Codex · Old/)).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "#23" }));
  fireEvent.click(screen.getByRole("link", { name: "← #2330" }));
  expect(screen.queryByTitle("Task notes")).toBeNull();
  expect(screen.queryByText(/Codex · Old/)).toBeNull();
  await flush();
  pending.resolve(response("Late"));
  await flush();
  expect(screen.getByText(/Codex · New/)).toBeTruthy();
});

it("a late task and estimate cannot replace the newly assigned task", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const timeline = vi.mocked(api.getPlannerTimeline);
  const first = Promise.withResolvers<Awaited<ReturnType<typeof api.getPlannerTimeline>>>();
  const forecast = Promise.withResolvers<Awaited<ReturnType<typeof api.getTaskUtility>>>();
  const planner = (number: number) => ({
    tasks: [
      {
        id: String(number),
        number,
        title: "Task " + number,
        status: "open" as const,
        startDate: null,
        dueDate: null,
        priority: null,
      },
    ],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  });
  timeline.mockReturnValueOnce(first.promise).mockResolvedValue(planner(7));
  get.mockReturnValueOnce(forecast.promise).mockResolvedValue({ ...snapshot, utility: null });
  const { rerender } = render(<TaskInfoPane session={session} sessions={[session]} readOnly />);
  expect(timeline).toHaveBeenCalledWith(expect.anything(), 2330);
  expect(get).toHaveBeenCalledWith(2330, expect.anything());
  rerender(<TaskInfoPane session={{ ...session, task: 7 }} sessions={[session]} readOnly />);
  await flush();
  expect(screen.getByText("Task 7")).toBeTruthy();
  first.resolve(planner(2330));
  forecast.resolve(snapshot);
  await flush();
  expect(screen.queryByText("Task 2330")).toBeNull();
  expect(screen.queryByText("45.09")).toBeNull();
  expect(screen.getByText("Task 7")).toBeTruthy();
});

it("block work stays above legacy detail and refreshes the same linked task without stale time", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const task = {
    id: "a",
    number: 2330,
    title: "Plan",
    status: "open" as const,
    priority: null,
    startDate: null,
    dueDate: null,
    description:
      "Choose the plan.\n\nDone when: Agreed.\n\nBackground\nEarlier context.\n\nWork in this block: #23 #23",
    notes: { html: "<style>p{color:#123}</style><p>#23</p><p>Evidence</p>", details: "", entries: [] },
  };
  const planner = (progress: number) => ({
    tasks: [
      task,
      {
        ...task,
        id: "b",
        number: 23,
        title: "Linked",
        dueDate: "2026-12-06T23:15",
        progress,
        description: "",
        notes: undefined,
      },
    ],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  });
  vi.mocked(api.getPlannerTimeline).mockResolvedValueOnce(planner(40)).mockResolvedValue(planner(75));
  get.mockResolvedValue(snapshot);
  const { container } = render(<TaskInfoPane session={session} sessions={[session]} readOnly />);
  await flush();
  const link = screen.getByRole("link", { name: /Linked/ });
  expect(link.textContent).toContain("40% · open · 15m left");
  expect(container.querySelector("header")?.textContent).toContain("Done when: Agreed.");
  expect(container.textContent).not.toContain("#123");
  expect(container.textContent).not.toContain("#23 #23");
  expect(
    link.compareDocumentPosition(screen.getByText(/Earlier context/)) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(link.textContent).toContain("75% · open · 14m left");
});

it("unfinished main work leads the block even when most workers are done", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const task = {
    id: "block",
    number: 2330,
    title: "Choose a date",
    priority: null,
    status: "open" as const,
    startDate: "2026-12-06T22:12",
    dueDate: "2026-12-06T23:12",
  };
  vi.mocked(api.getPlannerTimeline).mockResolvedValue({
    tasks: [
      {
        ...task,
        description: "Done when we agree.\n\nSupporting work: #4 #5\nMain work: #3 #2",
        notes: { html: "<p>Schedule options</p>", details: "", entries: [] },
      },
      { ...task, number: 2, id: "2", title: "Pick the date", progress: 30, dueDate: "2026-12-06T23:08" },
      ...[3, 4, 5].map((number) => ({
        ...task,
        id: String(number),
        number,
        title: "Check " + number,
        status: "done" as const,
      })),
    ],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  });
  get.mockResolvedValue(snapshot);
  const { container } = render(<TaskInfoPane session={session} sessions={[session]} readOnly />);
  await flush();
  expect(container.querySelector("header")?.textContent).toContain("12m left");
  expect(container.querySelector("header")?.textContent).not.toContain("%");
  expect(screen.getByText("1 unfinished")).toBeTruthy();
  const items = container.querySelectorAll("section:first-of-type a, section:first-of-type iframe");
  expect(Array.from(items, (item) => item.textContent || item.getAttribute("title"))).toEqual([
    expect.stringContaining("Pick the date#2 · 30% · open · 8m left"),
    expect.stringContaining("Check 3"),
    "Task notes",
    expect.stringContaining("Check 4"),
    expect.stringContaining("Check 5"),
  ]);
});

it("completed task names and live status stay in the work list through connection loss", async () => {
  const { TaskInfoPane } = await import("../TaskInfoPane");
  const block = {
    id: "block",
    number: 2330,
    title: "Block 1",
    status: "open" as const,
    priority: null,
    startDate: null,
    dueDate: null,
    description:
      "Work in this block\n#4 Old title\n#5 Review after #17\n#6 Unknown\n\nDone when we agree. Next #8.\n\nEvidence from #7 and #4",
  };
  const entry = { ...block, description: "", dueDate: "2026-12-06T23:15" };
  const result = (done: boolean) => ({
    tasks: [block, { ...entry, id: "7", number: 7, title: "Evidence only" }],
    linked: [
      { ...entry, id: "4", number: 4, title: "Finished", status: "done", progress: 5 },
      {
        ...entry,
        id: "5",
        number: 5,
        title: done ? "Approved" : "Review",
        status: done ? "done" : "open",
        progress: 55,
      },
    ],
    timeZone: "UTC",
    fetchedAt: new Date().toISOString(),
    truncated: false,
  });
  const timeline = vi.mocked(api.getPlannerTimeline);
  timeline.mockReset().mockResolvedValueOnce(result(false)).mockResolvedValueOnce(null).mockResolvedValue(result(true));
  render(<TaskInfoPane session={session} sessions={[session]} readOnly />);
  await flush();
  const rows = () => Array.from(document.querySelectorAll("section:first-of-type a:has(svg)"), (el) => el.textContent);
  expect(rows()).toEqual(["Review#5 · 55% · open · 15m left", "Task unavailable#6", "Finished#4 · 100% · done"]);
  expect(screen.queryByText(/Old title/)).toBeNull();
  expect(screen.getByText(/Evidence from/)).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole("status").textContent).toMatch(/stale/i);
  expect(rows()[0]).toContain("55%");
  act(() => window.dispatchEvent(new Event("online")));
  await flush();
  expect(screen.queryByText(/stale/i)).toBeNull();
  expect(rows()).toContain("Approved#5 · 100% · done");
  expect(screen.queryByText(/unfinished/)).toBeNull();
  timeline.mockImplementationOnce(
    (signal) =>
      new Promise((resolve) => {
        signal!.addEventListener("abort", () => resolve(null));
      }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  const pending = timeline.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(timeline.mock.calls.length).toBe(pending);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole("status").textContent).toMatch(/stale/i);
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(screen.queryByText(/stale/i)).toBeNull();
});

it("keeps fractional weights and forecast inputs visible so the formula reproduces both totals", async () => {
  get.mockResolvedValue({
    ...snapshot,
    utility: {
      terms: snapshot.utility.terms.map((t, i) => ({ ...t, weight: i ? 0.06 : 0.02, inverse: false })),
      divisor: 1.25,
    },
    estimate: { ...snapshot.estimate, stop: [40.01, 60], finish: [200, 70] },
  });
  render(<UtilityPane session={session} sessions={[session]} readOnly />);
  await flush();
  const pane = screen.getByTestId("utility-pane").textContent;
  for (const value of ["0.02 ×", "0.06 ×", "40.01 → 200", "/ 1.25", "3.52", "6.56", "+3.04"]) {
    expect(pane).toContain(value);
  }
});

it("keeps uncertainty and shared effects with the viewed forecast and never adds sibling gains", async () => {
  const evidence = { uncertainty: "Trial renewals vary", shared_effects: "Same renewal as #17, counted once" };
  for (const [notes, unknowns] of [
    [{}, 2],
    [evidence, 0],
    [{ ...evidence, uncertainty: " " }, 1],
  ] as const) {
    get.mockResolvedValue({ ...snapshot, source: 17, estimate: { ...snapshot.estimate, ...notes } });
    render(<UtilityPane session={session} sessions={[session]} readOnly />);
    await flush();
    expect(screen.queryAllByText("Unknown")).toHaveLength(unknowns);
    expect(screen.getByText("45.09")).toBeTruthy();
    expect(screen.getByText("46.01")).toBeTruthy();
    if (unknowns < 2) expect(screen.getByText(evidence.shared_effects)).toBeTruthy();
    if (!unknowns) expect(screen.getByText(evidence.uncertainty)).toBeTruthy();
    cleanup();
  }
});
