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
const sendSessionMessage = vi.fn((_id: string, _text: string) => Promise.resolve(null as string | null));
vi.mock("../../lib/api", () => ({
  getForYou: (id: string) => getForYou(id),
  closeForYou: (id: string, at: string, how: string) => closeForYou(id, at, how),
  sendSessionMessage: (id: string, text: string) => sendSessionMessage(id, text),
}));

afterEach(() => {
  cleanup();
  closeForYou.mockClear();
  sendSessionMessage.mockClear();
});

it("lists what the session tells you, each item whole; an answer reaches the agent with the item it answers", async () => {
  render(<ForYouPane sessionId="s1" />);
  const listed = await screen.findAllByTestId("for-you-item");
  expect(listed.map((li) => li.dataset.state)).toEqual(["answer", "info"]);
  expect(within(listed[0]!).getByText("Needs you · 7")).toBeTruthy();
  expect(within(listed[0]!).getByText("Every task sits under the task above it.")).toBeTruthy();
  expect(within(listed[1]!).getByText("For you · 3")).toBeTruthy();

  fireEvent.click(within(listed[0]!).getByText("Build it as drawn"));
  await waitFor(() => expect(closeForYou).toHaveBeenCalledWith("s1", items[0]!.posted_at, "answered"));
  // Viktor, 7 Dec: a reply on an item arrived bare, without what it answered
  expect(sendSessionMessage).toHaveBeenCalledWith(
    "s1",
    'Re "Build, change or drop the Timeline tree redraw (#2334)": Build it as drawn',
  );

  // a For you item is confirmed seen, which takes it out
  fireEvent.click(within(screen.getAllByTestId("for-you-item")[0]!).getByText("Seen"));
  expect(closeForYou).toHaveBeenCalledWith("s1", items[1]!.posted_at, "seen");
});

it("keeps a failed answer open and hides answering in read-only mode", async () => {
  sendSessionMessage.mockResolvedValueOnce("network_error");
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
