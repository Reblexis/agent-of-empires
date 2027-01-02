// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ForYouPane } from "../ForYouPane";
import { saveForYouDraft } from "../../lib/forYouDrafts";
import type { ForYouItem } from "../../lib/api";
import { startSending, type SendResult, type Waiting } from "../../lib/waitingQueue";

const items: ForYouItem[] = [
  {
    posted_at: "2026-12-06T23:52:00Z",
    state: "answer",
    score: 7,
    line: "Build, change or drop the Timeline tree redraw (#2334)",
    options: ["Build it as drawn"],
    body: "Every task sits under the task above it.",
  },
  { posted_at: "2026-12-06T23:40:00Z", state: "info", score: 3, line: "Sidebar tree built", body: null },
];
const globalItems = (rows: ForYouItem[], session_id = "s1") =>
  rows.map((item, index) => ({
    ...item,
    session_id,
    session_title: session_id,
    n: index + 1,
    global_score: item.score,
  }));
const getGlobalForYou = vi.fn(() => Promise.resolve({ items: globalItems(items) }));
const agentItem = (n: number, from_id: string | null, from_title: string, line: string) => ({
  n,
  posted_at: "2026-12-06T23:20:00Z",
  from_id,
  from_title,
  state: "info",
  score: 5,
  rank: null,
  reason: null,
  line,
  body: null,
  new: false,
});
const queues: import("../../lib/api").ForAgentQueue[] = [
  {
    session_id: "s2",
    session_title: "Other block",
    organized_at: null,
    items: [agentItem(1, "s9", "Forecaster block", "#2927 Forecaster brief")],
    handled: [],
  },
  {
    session_id: "w1",
    session_title: "#2904 Livestream",
    organized_at: null,
    items: [agentItem(1, "s1", "Block", "Your brief")],
    handled: [],
  },
  {
    session_id: "s3",
    session_title: "Sub",
    organized_at: null,
    items: [
      {
        n: 1,
        posted_at: "2026-12-06T23:30:00Z",
        from_id: null,
        from_title: "cron",
        state: "info",
        score: 2,
        rank: null,
        reason: null,
        line: "Nightly build green",
        body: null,
        new: false,
      },
    ],
    handled: [],
  },
  {
    session_id: "s1",
    session_title: "Block",
    organized_at: "2026-12-06T23:50:00Z",
    items: [
      {
        n: 5,
        posted_at: "2026-12-06T23:45:00Z",
        from_id: "w1",
        from_title: "#2904 Livestream",
        state: "answer",
        score: 7,
        rank: null,
        reason: null,
        line: "Pick the form",
        body: "Live or recorded.",
        new: false,
      },
      {
        n: 6,
        posted_at: "2026-12-06T23:51:00Z",
        from_id: "w2",
        from_title: "#2886 Queue",
        state: "info",
        score: 3,
        rank: 6,
        reason: "worker of the current task",
        line: "Started: 5%",
        body: null,
        new: true,
      },
    ],
    handled: [
      {
        n: 4,
        posted_at: "2026-12-06T23:40:00Z",
        from_id: "w2",
        from_title: "#2886 Queue",
        state: "info",
        line: "Brief read",
        how: "folded",
        closed_at: "2026-12-06T23:50:00Z",
        into: 6,
      },
      {
        n: 3,
        posted_at: "2026-12-06T23:30:00Z",
        from_id: "w1",
        from_title: "#2904 Livestream",
        state: "answer",
        line: "Which channel?",
        how: "answered",
        closed_at: "2026-12-06T23:35:00Z",
        into: null,
      },
    ],
  },
];
const getForAgent = vi.fn(() => Promise.resolve({ queues }));
const closeForYou = vi.fn((_id: string, _at: string, _how: string) => Promise.resolve(null as string | null));
const checkForYouReceipt = vi.fn<typeof import("../../lib/api").checkForYouReceipt>(async () => "received");
/** The server: what reaches it from the queue on the device. */
const deliver = vi.fn(async (_row: Waiting): Promise<SendResult> => ({ done: true, stage: "sent" }));
let online = true;
let stopSending = () => {};
const answerOf = (card: ForYouItem, text: string, session_id = "s1") =>
  expect.objectContaining({
    kind: "answer",
    session_id,
    text,
    card: expect.objectContaining({ posted_at: card.posted_at, line: card.line }),
  });
const messageOf = (session_id: string, text: string) => expect.objectContaining({ kind: "message", session_id, text });
const pasteImage = vi.fn((_id: string) => Promise.resolve("/p/shot one.png" as string | null));
const getForYouHtml = vi.fn(async () => null as string | null);
vi.mock("../../lib/api", () => ({
  getForYouHtml: () => getForYouHtml(),
  checkForYouReceipt: (...args: Parameters<typeof checkForYouReceipt>) => checkForYouReceipt(...args),
  getGlobalForYou: () => getGlobalForYou(),
  getForAgent: () => getForAgent(),
  closeForYou: (id: string, at: string, how: string) => closeForYou(id, at, how),
  pasteImage: (id: string) => pasteImage(id),
}));

// Global is hidden behind this flag; the tests below keep covering it.
beforeEach(() => {
  localStorage.setItem("aoe.forYouGlobal", "1");
  online = true;
  stopSending = startSending({ ready: async () => online, send: deliver });
});

afterEach(() => {
  cleanup();
  stopSending();
  vi.useRealTimers();
  vi.restoreAllMocks();
  checkForYouReceipt.mockClear();
  closeForYou.mockClear();
  deliver.mockReset().mockResolvedValue({ done: true, stage: "sent" });
  getGlobalForYou.mockImplementation(() => Promise.resolve({ items: globalItems(items) }));
  localStorage.clear();
});

// Every card of a long queue is there after several batches, which takes over a second on a busy machine.
const ALL_BATCHES = { timeout: 4000 };

const LONG = "Build it, but keep the old order for the phone.\nAnd show the time left per task.";

it("lists what the session tells you, each item whole; an answer reaches the agent with the item it answers", async () => {
  render(<ForYouPane sessionId="s1" />);
  const listed = await screen.findAllByTestId("for-you-item");
  expect(listed.map((li) => li.dataset.state)).toEqual(["answer", "info"]);
  fireEvent.click(screen.getByText("This session"));
  // each kind is a section of its own, under its heading with its count
  const sections = screen.getAllByTestId("for-you-section");
  expect(sections.map((s) => s.dataset.state)).toEqual(["answer", "info"]);
  expect(within(sections[0]!).getByRole("heading").textContent).toBe("Needs you1");
  expect(within(listed[0]!).getByRole("img", { name: "Priority 7 of 10" })).toBeTruthy();
  expect(within(listed[0]!).getByText("Every task sits under the task above it.")).toBeTruthy();
  expect(within(listed[1]!).getByRole("img", { name: "Priority 3 of 10" })).toBeTruthy();

  fireEvent.click(within(listed[0]!).getByText("Build it as drawn"));
  // Viktor, 7 Dec: a reply on an item arrived bare, without what it answered. The answer goes
  // through the queue's own route, which never waits on the terminal's input box.
  await waitFor(() => expect(deliver).toHaveBeenCalledWith(answerOf(items[0]!, "Build it as drawn")));
  await waitFor(() => expect(screen.getAllByTestId("for-you-item")).toHaveLength(1));

  // a For you item is confirmed seen, which takes it out
  fireEvent.click(within(screen.getAllByTestId("for-you-item")[0]!).getByText("Seen"));
  expect(closeForYou).toHaveBeenCalledWith("s1", items[1]!.posted_at, "seen");
});

it("brings a refused answer's card back, keeps the words, and hides answering in read-only mode", async () => {
  deliver.mockResolvedValueOnce({ refused: "The session is archived" });
  const { unmount } = render(<ForYouPane sessionId="s1" />);
  const [first] = await screen.findAllByTestId("for-you-item");
  fireEvent.click(within(first!).getByText("Build it as drawn"));
  expect(await screen.findByText("The session is archived")).toBeTruthy();
  expect(sentRow("Build it as drawn").textContent).toMatch(/^Not sent/);
  expect(screen.getAllByTestId("for-you-item")).toHaveLength(2);
  expect(closeForYou).not.toHaveBeenCalled();
  unmount();

  render(<ForYouPane sessionId="s1" readOnly />);
  const [ro] = await screen.findAllByTestId("for-you-item");
  expect(within(ro!).queryByLabelText("Answer")).toBeNull();
  expect(screen.queryByText("Done")).toBeNull();
  expect(screen.queryByText("Seen")).toBeNull();
});

// Viktor, 8 Dec: "when i switch tabs or hwatever it shouuld be saved there because it is diasppearing
// right now and sometimes i have long answer in that field which just gets lost"
it("a long answer typed into a For you item survives a refresh", async () => {
  const first = render(<ForYouPane sessionId="s1" />);
  fireEvent.change((await screen.findAllByLabelText("Answer"))[0]!, { target: { value: LONG } });
  first.unmount();

  // another session's queue does not show it
  getGlobalForYou.mockResolvedValueOnce({ items: globalItems(items, "s2") });
  const other = render(<ForYouPane sessionId="s2" />);
  expect(((await screen.findAllByLabelText("Answer"))[0]! as HTMLTextAreaElement).value).toBe("");
  other.unmount();

  render(<ForYouPane sessionId="s1" />);
  const box = (await screen.findAllByLabelText("Answer"))[0]! as HTMLTextAreaElement;
  expect(box.value).toBe(LONG);

  // Enter sends it whole and the draft is gone for good
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  expect(deliver).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(deliver).toHaveBeenCalledWith(answerOf(items[0]!, LONG)));
  await waitFor(() => expect(Object.keys(localStorage).some((k) => k.startsWith("aoe.forYouDraft."))).toBe(false));
});

// Viktor, 8 Dec: "when it gets refreshed/removed it shoudl be at leastsent with the response i typed in so far"
it("a long answer typed into a For you item survives the item being replaced", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    render(<ForYouPane sessionId="s1" />);
    fireEvent.change((await screen.findAllByLabelText("Answer"))[0]!, { target: { value: LONG } });

    // the session replaces the question with a newer one
    const newer: ForYouItem = {
      ...items[0]!,
      posted_at: "2026-12-07T01:00:00Z",
      line: "Ship the redraw today?",
      options: [],
    };
    getGlobalForYou.mockImplementation(() => Promise.resolve({ items: globalItems([newer]) }));
    await vi.advanceTimersByTimeAsync(3100);

    const listed = await screen.findAllByTestId("for-you-item");
    expect(listed).toHaveLength(2);
    const kept = listed[0]!;
    expect(kept.dataset.gone).toBe("true");
    expect(within(kept).getByText("No longer open")).toBeTruthy();
    expect(within(kept).getByText(items[0]!.line)).toBeTruthy();
    expect((within(kept).getByLabelText("Answer") as HTMLTextAreaElement).value).toBe(LONG);
    // nothing is sent for him
    expect(deliver).not.toHaveBeenCalled();

    // its card takes no answer any more, so the words go as a message that names it
    fireEvent.click(within(kept).getByText("Send"));
    await waitFor(() => expect(deliver).toHaveBeenCalledWith(messageOf("s1", `Re "${items[0]!.line}": ${LONG}`)));
    await waitFor(() => expect(screen.getAllByTestId("for-you-item")).toHaveLength(1));

    // a kept draft he does not want is discarded without closing anything on the server
    fireEvent.change(screen.getAllByLabelText("Answer")[0]!, { target: { value: "half a thought" } });
    getGlobalForYou.mockImplementation(() => Promise.resolve({ items: [] }));
    await vi.advanceTimersByTimeAsync(3100);
    fireEvent.click(await screen.findByText("Discard"));
    await waitFor(() => expect(screen.queryAllByTestId("for-you-item")).toHaveLength(0));
    expect(closeForYou).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

// Viktor, 8 Dec: an answer typed into Daily goals' queue was held 2 minutes for a terminal draft and
// looked lost, because the queue showed nothing about it.
it("an answer typed into a For you item reaches the session, and one held for the terminal input says so", async () => {
  const { rerender } = render(<ForYouPane sessionId="s1" />);
  const box = (await screen.findAllByLabelText("Answer"))[0]!;
  fireEvent.change(box, { target: { value: "yes, pay from the laptop" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(deliver).toHaveBeenCalledWith(answerOf(items[0]!, "yes, pay from the laptop")));
  expect(screen.queryByTestId("for-you-held")).toBeNull();
  rerender(<ForYouPane sessionId="s1" queued={1} />);
  expect(screen.getByTestId("for-you-held").textContent).toBe("1 message waits until the terminal input is empty");
  rerender(<ForYouPane sessionId="s1" queued={1} inputMissing />);
  expect(screen.getByTestId("for-you-held").textContent).toBe(
    "1 message waits. Terminal input not found for 2 minutes.",
  );
  const inspect = vi.fn();
  rerender(<ForYouPane sessionId="s1" queued={8} inputMissing overdue onInspectQueue={inspect} />);
  const held = screen.getByTestId("for-you-held");
  expect(held.textContent).toContain("8 messages wait. Terminal input not found for 2 minutes.");
  expect(held.textContent).toContain("Oldest waiting 5+ minutes.");
  expect(held.textContent).not.toMatch(/failed/i);
  fireEvent.click(within(held).getByRole("button", { name: "Open Terminal" }));
  expect(inspect).toHaveBeenCalledTimes(1);
  rerender(<ForYouPane sessionId="s1" queued={0} />);
  expect(screen.queryByTestId("for-you-held")).toBeNull();
});

// Viktor, 9 Dec: "also the for you should support typing into an input field there ... btw all input fields
// should support images pasting as wlell tehre"
it("a For you item takes an answer too, and an image pasted into a box goes with the answer as its path", async () => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  try {
    render(<ForYouPane sessionId="s1" />);
    const listed = await screen.findAllByTestId("for-you-item");
    const info = listed[1]!;
    expect(info.dataset.state).toBe("info");
    const box = within(info).getByLabelText("Answer");
    const image = new File(["x"], "shot.png", { type: "image/png" });
    fireEvent.paste(box, {
      clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => image }] },
    });
    await waitFor(() => expect(within(info).getByTestId("pasted-image").dataset.status).toBe("ready"));
    expect(pasteImage).toHaveBeenCalledWith("s1");
    fireEvent.click(screen.getByText("This session"));
    expect(within(info).getByTestId("pasted-image").dataset.status).toBe("ready");
    // an image alone is an answer
    fireEvent.click(within(info).getByText("Send"));
    await waitFor(() => expect(deliver).toHaveBeenCalledWith(answerOf(items[1]!, "/p/shot\\ one.png")));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps matching timestamps and numbers separate across owners and lanes", async () => {
  const offline = { ...globalItems([items[1]!], "offline")[0]!, posted_at: items[0]!.posted_at, global_score: 10 };
  getGlobalForYou.mockResolvedValue({ items: [offline, ...globalItems([items[0]!])] });
  const { rerender } = render(<ForYouPane sessionId="s1" />);
  const [first, second] = await screen.findAllByTestId("for-you-item");
  fireEvent.click(screen.getByText("Global"));
  fireEvent.click(screen.getByRole("button", { name: "All open" }));
  expect(within(first!).getByLabelText("Daily goals changed global priority from 3 to 10")).toBeTruthy();
  const box = within(first!).getByLabelText("Answer");
  fireEvent.change(box, { target: { value: "remote" } });
  fireEvent.change(within(second!).getByLabelText("Answer"), { target: { value: "local" } });
  fireEvent.click(screen.getByText("This session"));
  expect(screen.getAllByRole("textbox", { name: "Answer" })).toEqual([within(second!).getByLabelText("Answer")]);
  rerender(<ForYouPane sessionId="offline" />);
  expect(screen.getAllByRole("textbox", { name: "Answer" })).toEqual([box]);
  expect(within(first!).getByLabelText("Priority 3 of 10")).toBeTruthy();
  fireEvent.click(screen.getByText("Global"));
  expect((box as HTMLTextAreaElement).value).toBe("remote");
  rerender(<ForYouPane sessionId="s1" />);
  closeForYou.mockResolvedValueOnce("offline");
  fireEvent.click(within(first!).getByText("Seen"));
  await waitFor(() => expect(closeForYou).toHaveBeenCalledTimes(1));
  expect(screen.getByDisplayValue("remote")).toBeTruthy();
  fireEvent.click(within(first!).getByText("Seen"));
  await waitFor(() => expect(screen.getAllByRole("textbox", { name: "Answer" })).toHaveLength(1));
  expect(closeForYou).toHaveBeenCalledWith("offline", offline.posted_at, "seen");
  expect(screen.getByDisplayValue("local")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Global 1" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "This session 1" })).toBeTruthy();
});

it("Global keeps a closed owner's draft inside its profile", async () => {
  saveForYouDraft("foreign", items[0]!, "other profile");
  saveForYouDraft("closed", items[0]!, "current profile");
  const sessions = [
    { id: "closed", profile: "current" },
    { id: "foreign", profile: "other" },
  ];
  render(<ForYouPane sessions={sessions} profile="current" sessionId="s1" />);
  expect(await screen.findByDisplayValue("current profile")).toBeTruthy();
  expect(screen.queryByDisplayValue("other profile")).toBeNull();
});

it("avoids lag opening For you by measuring only populated answers and resets a cleared draft", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(80);
  try {
    getGlobalForYou.mockResolvedValueOnce({ items: globalItems([items[0]!]) });
    render(<ForYouPane sessionId="s1" />);
    const answer = await screen.findByLabelText("Answer");
    expect(height).not.toHaveBeenCalled();
    fireEvent.change(answer, { target: { value: LONG } });
    expect(answer.style.height).toBe("82px");
    fireEvent.change(answer, { target: { value: "" } });
    expect(answer.style.height).toBe("");
    expect(height).toHaveBeenCalledTimes(1);
  } finally {
    height.mockRestore();
  }
});

it("opens a long queue without waiting for every card and keeps the first answer", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    ...items[0]!,
    posted_at: new Date(1700000000000 + i * 1000).toISOString(),
    line: String(i),
    body: null,
  }));
  getGlobalForYou.mockResolvedValueOnce({ items: globalItems(rows) });
  const { container } = render(<ForYouPane sessionId="s1" />);
  let first: HTMLTextAreaElement | null = null;
  let initialCount = 0;
  const batches = new Set<number>();
  const observer = new MutationObserver(() => {
    const boxes = container.querySelectorAll<HTMLTextAreaElement>('[aria-label="Answer"]');
    if (boxes.length) batches.add(boxes.length);
    if (boxes.length && !first) {
      initialCount = boxes.length;
      first = boxes[0]!;
      fireEvent.change(first, { target: { value: LONG } });
    }
  });
  observer.observe(container, { childList: true, subtree: true });
  try {
    await waitFor(
      () => expect(container.querySelectorAll<HTMLTextAreaElement>('[aria-label="Answer"]')).toHaveLength(rows.length),
      ALL_BATCHES,
    );
    expect(initialCount).toBeGreaterThan(0);
    expect(initialCount).toBeLessThan(rows.length);
    expect(batches.size).toBeGreaterThan(2);
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Answer"]')).toBe(first);
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Answer"]')?.value).toBe(LONG);
  } finally {
    observer.disconnect();
  }
});

const marker = () => screen.getByRole("button", { name: /^Sent messages/ });
const openDetails = () => {
  if (marker().getAttribute("aria-expanded") === "false") fireEvent.click(marker());
};

it("an answer leaves only a marker, whose details follow it until it is delivered", async () => {
  const digest = "a".repeat(64);
  deliver.mockResolvedValueOnce({ done: true, stage: "queued", digest });
  const first = render(<ForYouPane sessionId="s1" profile="main" />);
  await screen.findAllByTestId("for-you-item");
  expect(screen.queryByRole("button", { name: /^Sent messages/ })).toBeNull();
  fireEvent.click(await screen.findByText("Build it as drawn"));
  await waitFor(() => expect(marker().getAttribute("aria-label")).toBe("Sent messages: 1 on its way"));
  expect(screen.queryByTestId("for-you-sent")).toBeNull();
  first.unmount();
  getGlobalForYou.mockResolvedValue({ items: [] });
  render(<ForYouPane sessionId="s1" profile="main" />);
  openDetails();
  expect(sentRow("Build it as drawn").textContent).toMatch(/^Sent/);
  checkForYouReceipt.mockResolvedValueOnce("unknown");
  fireEvent.click(screen.getByText("Check"));
  await waitFor(() => expect(sentRow("Build it as drawn").textContent).toMatch(/^Not confirmed/));
  expect(marker().getAttribute("aria-label")).toBe("Sent messages: 1 not confirmed");
  fireEvent.click(screen.getByText("Check"));
  await waitFor(() => expect(sentRow("Build it as drawn").textContent).toMatch(/^Delivered/));
  expect(marker().getAttribute("aria-label")).toBe("Sent messages: none on its way");
  expect(checkForYouReceipt).toHaveBeenCalledWith("s1", items[0]!.posted_at, digest);
  expect(deliver).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByTestId("for-you-sent")).toBeNull();
  openDetails();
  fireEvent.click(screen.getByLabelText("Dismiss message"));
  expect(screen.queryByRole("button", { name: /^Sent messages/ })).toBeNull();
});

it("an answer typed into a terminal is delivered, and rows of yesterday go", async () => {
  const row = (n: number, stage: string, hours: number) => ({
    owner: "s1",
    title: "Owner",
    n,
    posted: `2026-12-26T0${n}:00:00Z`,
    time: new Date(Date.now() - hours * 3600_000).toISOString(),
    stage,
  });
  localStorage.setItem(
    "aoe.forYouReceipts.main",
    JSON.stringify([row(1, "sent", 1), row(2, "sent", 25), row(3, "received", 30), row(4, "unknown", 48)]),
  );
  render(<ForYouPane sessionId="s1" profile="main" />);
  openDetails();
  expect(screen.getAllByTestId("for-you-sent").map((r) => r.textContent)).toEqual([
    expect.stringMatching(/^Delivered.*#1/),
    expect.stringMatching(/^Not confirmed.*#4/),
  ]);
});

it("opens a document in its own window, on a dashboard page and never as a page of its own origin", async () => {
  getGlobalForYou.mockResolvedValue({ items: globalItems([{ ...items[0]!, html_revision: "rev-1" }]) });
  getForYouHtml.mockResolvedValue("<p>Plan</p>");
  render(<ForYouPane sessionId="s1" profile="main" />);
  const link = await screen.findByRole("link", { name: "Open in its own window" });
  expect(link.getAttribute("href")).toBe("/for-you/s1/rev-1");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(link.getAttribute("target")).toBe("_blank");
});

it("opens on This session for the selected session and keeps Global one tap away", async () => {
  const other = globalItems([items[1]!], "s2")[0]!;
  getGlobalForYou.mockResolvedValue({ items: [other, ...globalItems([items[0]!])] });
  render(<ForYouPane sessionId="s1" />);
  await screen.findAllByTestId("for-you-item");
  expect(screen.getAllByRole("textbox", { name: "Answer" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "This session 1" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Global 2" }).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("Global"));
  // Global is rows with one card open; opening a row closes the other, All open opens both.
  expect(screen.getAllByRole("textbox", { name: "Answer" })).toHaveLength(1);
  expect(screen.getByText("Sidebar tree built").closest("[data-compact]")).toBeNull();
  const row = screen.getByText(/Timeline tree redraw/).closest("li")!;
  expect(row.dataset.compact).toBe("true");
  fireEvent.click(within(row).getByRole("button"));
  expect(screen.getByText("Sidebar tree built").closest("[data-compact]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "All open" }));
  expect(screen.getAllByRole("textbox", { name: "Answer" })).toHaveLength(2);
});

it("mounts the selected session's cards first in a long queue", async () => {
  const others = Array.from({ length: 60 }, (_, i) => ({
    ...items[1]!,
    posted_at: new Date(1700000000000 + i * 1000).toISOString(),
    line: String(i),
  }));
  getGlobalForYou.mockResolvedValueOnce({ items: [...globalItems(others, "s2"), ...globalItems([items[0]!])] });
  const { container } = render(<ForYouPane sessionId="s1" />);
  await waitFor(() => expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Answer"]')).toBeTruthy());
  expect(screen.getByText("Build it as drawn")).toBeTruthy();
  expect(container.querySelectorAll<HTMLTextAreaElement>('[aria-label="Answer"]').length).toBeLessThan(61);
  await waitFor(
    () => expect(container.querySelectorAll<HTMLTextAreaElement>('[aria-label="Answer"]')).toHaveLength(61),
    ALL_BATCHES,
  );
});

it("opens on Global while no session is selected", async () => {
  render(<ForYouPane sessionId={null} />);
  expect(await screen.findAllByTestId("for-you-item")).toHaveLength(2);
  expect(screen.getByRole("button", { name: /^Global/ }).getAttribute("aria-pressed")).toBe("true");
});

const receiptKey = "aoe.forYouReceipts.main";
const stale = {
  owner: "s1",
  title: "Owner",
  n: 39,
  posted: items[0]!.posted_at,
  time: new Date().toISOString(),
  digest: "b".repeat(64),
  stage: "queued",
};
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

it("refreshes stale receipts without replaying replies or losing drafts", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  localStorage.setItem(receiptKey, JSON.stringify([stale, stale, { ...stale, owner: "s2", stage: "unknown" }]));
  saveForYouDraft("s1", items[0]!, LONG);
  const pane = render(<ForYouPane sessionId="s1" profile="main" />);
  fireEvent.click(screen.getByText("Global"));
  await advance(5000);
  expect(checkForYouReceipt).not.toHaveBeenCalled();
  openDetails();
  const delivered = () => screen.queryAllByText("Delivered");
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await advance(1000);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(1);
  expect(delivered()).toHaveLength(1);
  await advance(3000);
  expect(delivered()).toHaveLength(2);
  fireEvent.click(screen.getByText("This session"));
  expect(delivered()).toHaveLength(1);
  expect((screen.getAllByLabelText("Answer")[0] as HTMLTextAreaElement).value).toBe(LONG);
  pane.unmount();
  render(<ForYouPane sessionId="s1" profile="main" />);
  fireEvent.click(screen.getByText("Global"));
  await advance(5000);
  openDetails();
  expect(delivered()).toHaveLength(2);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(2);
  expect(deliver).not.toHaveBeenCalled();
  expect(closeForYou).not.toHaveBeenCalled();
});

it("keeps checking a reply that waits, ever less often, until it is handed over", async () => {
  vi.useFakeTimers();
  localStorage.setItem(receiptKey, JSON.stringify([{ ...stale, digest: undefined }]));
  checkForYouReceipt.mockRejectedValueOnce(new Error("offline"));
  for (let i = 1; i < 9; i++) checkForYouReceipt.mockResolvedValueOnce("queued");
  checkForYouReceipt.mockResolvedValueOnce("sent");
  render(<ForYouPane sessionId="s1" profile="main" />);
  openDetails();
  await advance(1000);
  expect(sentRow("Owner").textContent).toMatch(/^Not confirmed/);
  for (let i = 0; i < 12; i++) await advance(310_000);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(10);
  expect(sentRow("Owner").textContent).toMatch(/^Delivered/);
});

it("ignores late receipt checks after dismissal or switching profiles", async () => {
  vi.useFakeTimers();
  localStorage.setItem(receiptKey, JSON.stringify([stale, { ...stale, owner: "s2" }]));
  const first = Promise.withResolvers<"received">(),
    second = Promise.withResolvers<"received">();
  checkForYouReceipt.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const pane = render(<ForYouPane sessionId="s1" profile="main" />);
  fireEvent.click(screen.getByText("Global"));
  await advance(5000);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(1);
  openDetails();
  fireEvent.click(screen.getAllByLabelText("Dismiss message")[0]!);
  first.resolve("received");
  await advance(0);
  await advance(4000);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(2);
  pane.rerender(<ForYouPane sessionId="s1" profile="other" />);
  second.resolve("received");
  await advance(0);
  expect(screen.queryByText("Delivered")).toBeNull();
  expect(JSON.parse(localStorage.getItem(receiptKey)!)).toEqual([{ ...stale, owner: "s2" }]);
  expect(localStorage.getItem("aoe.forYouReceipts.other")).toBeNull();
});

it("keeps the refresh deadline through rerenders and never downgrades proof from another tab", async () => {
  vi.useFakeTimers();
  localStorage.setItem(receiptKey, JSON.stringify([stale]));
  const pending = Promise.withResolvers<"unknown">();
  checkForYouReceipt.mockReturnValueOnce(pending.promise);
  const pane = render(<ForYouPane sessionId="s1" profile="main" />);
  await advance(700);
  pane.rerender(<ForYouPane sessionId="s1" profile="main" queued={1} />);
  await advance(400);
  expect(checkForYouReceipt).toHaveBeenCalledTimes(1);
  localStorage.setItem(receiptKey, JSON.stringify([{ ...stale, stage: "received" }]));
  pending.resolve("unknown");
  await advance(0);
  openDetails();
  expect(screen.getByText("Delivered")).toBeTruthy();
});

it("hides Global unless the browser flag brings it back", async () => {
  localStorage.removeItem("aoe.forYouGlobal");
  render(<ForYouPane sessionId={null} />);
  const lanes = screen.getByRole("group", { name: "For you lanes" });
  await waitFor(() => expect(getGlobalForYou).toHaveBeenCalled());
  expect(
    within(lanes)
      .getAllByRole("button")
      .map((b) => b.textContent?.replace(/\s*\d+$/, "")),
  ).toEqual(["This session", "Agents"]);
  expect(
    within(lanes)
      .getByRole("button", { name: /^This session/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(await screen.findByText("No open items in this session")).toBeTruthy();
});

it("shows what the selected session and its agents tell each other in a read-only Agents lane, its own queue first", async () => {
  const sessions = [
    { id: "s1", profile: "main", parent_session_id: null },
    { id: "s3", profile: "main", parent_session_id: "s1" },
    { id: "s2", profile: "main", parent_session_id: null },
  ];
  const { rerender } = render(<ForYouPane sessionId="s1" sessions={sessions} profile="main" />);
  // s2's queue belongs to another block: neither shown nor counted
  const lane = await screen.findByRole("button", { name: /^Agents\s*4$/ });
  fireEvent.click(lane);
  expect(lane.getAttribute("aria-pressed")).toBe("true");
  const shown = screen.getAllByTestId("for-agent-queue");
  // w1 got s1's brief; s3 is s1's sub-session
  expect(shown.map((q) => within(q).getAllByRole("link")[0]!.textContent)).toEqual([
    "Block",
    "#2904 Livestream",
    "Sub",
  ]);
  expect(screen.queryByText("#2927 Forecaster brief")).toBeNull();
  const [ask, report] = within(shown[0]!).getAllByTestId("for-agent-item");
  expect(ask!.dataset.state).toBe("answer");
  expect(within(ask!).getByText("Ask")).toBeTruthy();
  expect(within(ask!).getByText("Live or recorded.")).toBeTruthy();
  // the organizer's rank shows with the sender's score it replaced, and its reason
  expect(within(report!).getByLabelText("Priority 6 of 10")).toBeTruthy();
  expect(within(report!).getByLabelText("Sender's score 3")).toBeTruthy();
  expect(within(report!).getByTestId("for-agent-reason").textContent).toContain("worker of the current task");
  expect(within(report!).getByText("new")).toBeTruthy();
  expect(within(shown[0]!).getByText(/^organized /)).toBeTruthy();
  // what left the queue stays visible, folded: how, who, what
  const handled = within(shown[0]!).getByTestId("for-agent-handled");
  expect(within(handled).getByText("Handled 2")).toBeTruthy();
  expect(
    within(handled)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    expect.stringMatching(/^folded into #6#2886 Queue#4.*Brief read$/),
    expect.stringMatching(/^answered#2904 Livestream#3.*Which channel\?$/),
  ]);
  expect(within(shown[2]!).queryByTestId("for-agent-handled")).toBeNull();
  // a sender that is no session is plain text; nothing here answers or closes
  expect(within(shown[2]!).queryByRole("link", { name: "cron" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Answer" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Seen" })).toBeNull();
  // back on a For you lane the cards return
  fireEvent.click(screen.getByText("This session"));
  expect(screen.queryByTestId("for-agent-queue")).toBeNull();
  expect(screen.getAllByTestId("for-you-item").length).toBeGreaterThan(0);
  // with no session selected, every queue shows
  rerender(<ForYouPane sessionId={null} sessions={sessions} profile="main" />);
  fireEvent.click(await screen.findByRole("button", { name: /^Agents\s*5$/ }));
  expect(screen.getAllByTestId("for-agent-queue")).toHaveLength(4);
});

const team = [
  { id: "s1", title: "Block", profile: "main" },
  { id: "a1", title: "Assistant", profile: "main" },
];
const sentRow = (text: string) => screen.getAllByTestId("for-you-sent").find((r) => r.textContent?.includes(text))!;

// The box for writing without a card.
it("writes to the open session without a card, to the Assistant with none open, and keeps the draft", async () => {
  getGlobalForYou.mockImplementation(() => Promise.resolve({ items: [] }));
  // A choice remembered by the row that is gone must not matter.
  localStorage.setItem("aoe.forYouTo", "s1");
  const pane = (sessionId: string | null) => <ForYouPane sessionId={sessionId} profile="main" sessions={team} />;
  const first = render(pane("s1"));
  const box = () => screen.getByLabelText("Write to a session") as HTMLTextAreaElement;
  expect(box().placeholder).toBe("Write to Block");
  expect(screen.queryByLabelText("To")).toBeNull();
  fireEvent.change(box(), { target: { value: LONG } });
  first.unmount();
  const { rerender } = render(pane("s1"));
  expect(box().value).toBe(LONG);
  // Switching while something is typed keeps the words and names the new session.
  rerender(pane("a1"));
  expect(box().placeholder).toBe("Write to Assistant");
  expect(box().value).toBe(LONG);
  fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
  expect(deliver).not.toHaveBeenCalled();
  fireEvent.keyDown(box(), { key: "Enter" });
  await waitFor(() => expect(deliver).toHaveBeenCalledWith(messageOf("a1", LONG)));
  expect(box().value).toBe("");

  for (const [open, to] of [
    ["s1", "s1"],
    [null, "a1"],
  ] as const) {
    rerender(pane(open));
    fireEvent.change(box(), { target: { value: `with ${open} open` } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(deliver).toHaveBeenLastCalledWith(messageOf(to, `with ${open} open`)));
  }
});

it("a refused message keeps its words and is tried again as the same message", async () => {
  getGlobalForYou.mockImplementation(() => Promise.resolve({ items: [] }));
  deliver.mockResolvedValueOnce({ refused: "The session is not ready" });
  render(<ForYouPane sessionId="a1" profile="main" sessions={team} />);
  fireEvent.change(screen.getByLabelText("Write to a session"), { target: { value: "hello" } });
  fireEvent.keyDown(screen.getByLabelText("Write to a session"), { key: "Enter" });
  await waitFor(() => expect(sentRow("hello").textContent).toContain("Not sent"));
  fireEvent.click(within(sentRow("hello")).getByText("Try again"));
  // Taken, and not in the server's list yet: on its way, never gone.
  await waitFor(() => expect(marker().getAttribute("aria-label")).toBe("Sent messages: 1 on its way"));
  expect(screen.queryByTestId("for-you-sent")).toBeNull();
  const [one, two] = deliver.mock.calls;
  expect(two![0].id).toBe(one![0].id);
});

it("without a connection a message and an answer wait in view, survive a reload, and can be changed", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  online = false;
  const pane = () => render(<ForYouPane sessionId="s1" profile="main" sessions={team} />);
  const first = pane();
  const box = () => screen.getByLabelText("Write to a session") as HTMLTextAreaElement;
  fireEvent.click(within((await screen.findAllByTestId("for-you-item"))[0]!).getByText("Build it as drawn"));
  fireEvent.change(box(), { target: { value: "hello" } });
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(box().value).toBe("");
  // The answered card is gone at once.
  expect(screen.getAllByTestId("for-you-item")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(sentRow("hello").textContent).toMatch(/^Waiting/);
  first.unmount();

  pane();
  expect(await screen.findAllByTestId("for-you-item")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2000);
  fireEvent.click(within(sentRow("hello")).getByText("Change"));
  expect(box().value).toBe("hello");
  fireEvent.click(within(sentRow("Build it as drawn")).getByText("Change"));
  await waitFor(() => expect(screen.getAllByTestId("for-you-item")).toHaveLength(2));
  expect(screen.getByDisplayValue("Build it as drawn")).toBeTruthy();
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(deliver).not.toHaveBeenCalled();
  online = true;
  await vi.advanceTimersByTimeAsync(11_000);
  expect(deliver.mock.calls.map(([row]) => row.text)).toEqual(["hello"]);
});

it("shows where each message is, and the answer card carries his words", async () => {
  const at = new Date().toISOString();
  const message = (id: string, n: number, stage: string, answered: string | null = null) => ({
    id,
    session_id: "a1",
    n,
    text: id,
    sent_at: at,
    stage,
    answered,
  });
  const messages = [message("waiting", 3, "queued"), message("there", 4, "sent"), message("replied", 5, "sent", at)];
  const card = { ...globalItems([{ ...items[1]!, posted_at: at }], "a1")[0]!, re: { n: 5, text: "replied" } };
  getGlobalForYou.mockImplementation(() => Promise.resolve({ items: [card], messages }) as never);
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  render(<ForYouPane sessionId="a1" profile="main" sessions={team} />);
  await waitFor(() => expect(marker().getAttribute("aria-label")).toBe("Sent messages: 1 on its way"));
  expect(screen.queryByTestId("for-you-sent")).toBeNull();
  openDetails();
  expect(screen.getAllByTestId("for-you-sent")).toHaveLength(3);
  expect(sentRow("waiting").textContent).toContain("Sent");
  expect(sentRow("there").textContent).toContain("Delivered");
  expect(sentRow("replied").textContent).toContain("Answered");
  expect((await screen.findByTestId("for-you-re")).textContent).toBe("replied");
  fireEvent.click(within(sentRow("replied")).getByText("Open"));
  expect(scrolled).toHaveBeenCalled();
  openDetails();
  fireEvent.click(within(sentRow("there")).getByLabelText("Dismiss message"));
  expect(screen.getAllByTestId("for-you-sent")).toHaveLength(2);
});
