// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ForYouPane } from "../ForYouPane";
import type { ForYouItem } from "../../lib/api";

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
const getForYou = vi.fn((_id: string) => Promise.resolve({ items }));
const closeForYou = vi.fn((_id: string, _at: string, _how: string) => Promise.resolve(null));
const answerForYou = vi.fn((_id: string, _at: string, _text: string) => Promise.resolve(null as string | null));
const pasteImage = vi.fn((_id: string) => Promise.resolve("/p/shot one.png" as string | null));
vi.mock("../../lib/api", () => ({
  getForYou: (id: string) => getForYou(id),
  closeForYou: (id: string, at: string, how: string) => closeForYou(id, at, how),
  answerForYou: (id: string, at: string, text: string) => answerForYou(id, at, text),
  pasteImage: (id: string) => pasteImage(id),
}));

afterEach(() => {
  cleanup();
  closeForYou.mockClear();
  answerForYou.mockClear();
  getForYou.mockImplementation(() => Promise.resolve({ items }));
  localStorage.clear();
});

const LONG = "Build it, but keep the old order for the phone.\nAnd show the time left per task.";

it("lists what the session tells you, each item whole; an answer reaches the agent with the item it answers", async () => {
  render(<ForYouPane sessionId="s1" />);
  const listed = await screen.findAllByTestId("for-you-item");
  expect(listed.map((li) => li.dataset.state)).toEqual(["answer", "info"]);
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
  await waitFor(() =>
    expect(answerForYou).toHaveBeenCalledWith(
      "s1",
      items[0]!.posted_at,
      'Re "Build, change or drop the Timeline tree redraw (#2334)": Build it as drawn',
    ),
  );
  await waitFor(() => expect(screen.getAllByTestId("for-you-item")).toHaveLength(1));

  // a For you item is confirmed seen, which takes it out
  fireEvent.click(within(screen.getAllByTestId("for-you-item")[0]!).getByText("Seen"));
  expect(closeForYou).toHaveBeenCalledWith("s1", items[1]!.posted_at, "seen");
});

it("keeps a failed answer open and hides answering in read-only mode", async () => {
  answerForYou.mockResolvedValueOnce("network_error");
  const { unmount } = render(<ForYouPane sessionId="s1" />);
  const [first] = await screen.findAllByTestId("for-you-item");
  fireEvent.click(within(first!).getByText("Build it as drawn"));
  expect(await screen.findByText("Not sent: network_error")).toBeTruthy();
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
  const other = render(<ForYouPane sessionId="s2" />);
  expect(((await screen.findAllByLabelText("Answer"))[0]! as HTMLTextAreaElement).value).toBe("");
  other.unmount();

  render(<ForYouPane sessionId="s1" />);
  const box = (await screen.findAllByLabelText("Answer"))[0]! as HTMLTextAreaElement;
  expect(box.value).toBe(LONG);

  // Enter sends it whole and the draft is gone for good
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  expect(answerForYou).not.toHaveBeenCalled();
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(answerForYou).toHaveBeenCalledWith("s1", items[0]!.posted_at, expect.stringContaining(LONG)),
  );
  await waitFor(() => expect(localStorage.length).toBe(0));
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
    getForYou.mockImplementation(() => Promise.resolve({ items: [newer] }));
    await vi.advanceTimersByTimeAsync(3100);

    const listed = await screen.findAllByTestId("for-you-item");
    expect(listed).toHaveLength(2);
    const kept = listed[0]!;
    expect(kept.dataset.gone).toBe("true");
    expect(within(kept).getByText("No longer open")).toBeTruthy();
    expect(within(kept).getByText(items[0]!.line)).toBeTruthy();
    expect((within(kept).getByLabelText("Answer") as HTMLTextAreaElement).value).toBe(LONG);
    // nothing is sent for him
    expect(answerForYou).not.toHaveBeenCalled();

    fireEvent.click(within(kept).getByText("Send"));
    await waitFor(() =>
      expect(answerForYou).toHaveBeenCalledWith("s1", items[0]!.posted_at, `Re "${items[0]!.line}": ${LONG}`),
    );
    await waitFor(() => expect(screen.getAllByTestId("for-you-item")).toHaveLength(1));

    // a kept draft he does not want is discarded without closing anything on the server
    fireEvent.change(screen.getAllByLabelText("Answer")[0]!, { target: { value: "half a thought" } });
    getForYou.mockImplementation(() => Promise.resolve({ items: [] }));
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
  await waitFor(() =>
    expect(answerForYou).toHaveBeenCalledWith(
      "s1",
      items[0]!.posted_at,
      `Re "${items[0]!.line}": yes, pay from the laptop`,
    ),
  );
  expect(screen.queryByTestId("for-you-held")).toBeNull();
  rerender(<ForYouPane sessionId="s1" queued={1} />);
  expect(screen.getByTestId("for-you-held").textContent).toBe("1 message waits until the terminal input is empty");
});

it("an item the session marked outdated or addressed stays open, marked, for you to clear", async () => {
  getForYou.mockImplementation(() =>
    Promise.resolve({
      items: [
        { ...items[0]!, mark: { at: "2026-12-07T00:00:00Z", kind: "addressed" as const } },
        { ...items[1]!, mark: { at: "2026-12-07T00:00:00Z", kind: "outdated" as const } },
      ],
    }),
  );
  render(<ForYouPane sessionId="s1" />);
  const listed = await screen.findAllByTestId("for-you-item");
  expect(listed.map((li) => within(li).getByTestId("for-you-mark").textContent)).toEqual(["Addressed", "Outdated"]);
  fireEvent.click(within(listed[1]!).getByText("Seen"));
  await waitFor(() => expect(closeForYou).toHaveBeenCalledWith("s1", items[1]!.posted_at, "seen"));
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
    // an image alone is an answer
    fireEvent.click(within(info).getByText("Send"));
    await waitFor(() =>
      expect(answerForYou).toHaveBeenCalledWith("s1", items[1]!.posted_at, `Re "${items[1]!.line}": /p/shot\\ one.png`),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
