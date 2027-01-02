// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearWaiting,
  editWaiting,
  enqueue,
  kick,
  sendAsMessage,
  startSending,
  takeBack,
  waitingRows,
  type SendResult,
  type Waiting,
} from "./waitingQueue";

const put = (id: string, session_id = "s1", text = id) => enqueue({ id, kind: "message", session_id, text });
const ids = () => waitingRows().map((r) => r.id);
let stop = () => {};
const start = (send: (row: Waiting) => Promise<SendResult>) => {
  stop = startSending(send);
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("messages waiting on the device", () => {
  it("keeps a message with no answer, then sends it by itself under the same id, in order per session", async () => {
    let online = false;
    const tries: string[] = [];
    start(async (row) => {
      tries.push(row.id);
      if (!online) throw new TypeError("network");
      return { done: true };
    });
    put("a");
    put("b");
    put("c", "s2");
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(tries).not.toContain("b");

    online = true;
    tries.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tries).toEqual(["a", "b", "c"]);
    expect(ids()).toEqual([]);
  });

  it("is read back from the device half way through a try, and a try without an answer ends", async () => {
    put("a");
    expect(JSON.parse(localStorage.getItem("aoe.waiting")!)).toMatchObject([{ id: "a", tried: false }]);
    const send = vi.fn(() => new Promise<SendResult>(() => {}));
    start(send);
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(localStorage.getItem("aoe.waiting")!)).toMatchObject([{ id: "a", tried: true }]);
    send.mockResolvedValue({ done: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ids()).toEqual([]);
  });

  it("can be changed or taken back only until a try has started", async () => {
    put("a");
    put("b");
    expect(editWaiting("a", "other words")).toBe(true);
    expect(takeBack("b")).toBe(true);
    expect(waitingRows()).toMatchObject([{ id: "a", text: "other words" }]);
    const sent: string[] = [];
    start(async (row) => {
      sent.push(row.text);
      return { again: true };
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["other words"]);
    expect(editWaiting("a", "too late")).toBe(false);
    expect(takeBack("a")).toBe(false);
  });

  it("keeps a refused answer's words without holding back later ones, and can send them as a message", async () => {
    const sent: Waiting[] = [];
    start(async (row) => {
      sent.push(row);
      return row.kind === "answer" ? { refused: "card_closed" } : { done: true };
    });
    enqueue({
      id: "a",
      kind: "answer",
      session_id: "s1",
      text: "yes",
      card: { posted_at: "2027-01-02T10:00:00Z", line: "Merge it?" },
    });
    put("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(waitingRows()).toMatchObject([{ id: "a", text: "yes", state: "refused", why: "card_closed" }]);
    sendAsMessage("a", "new");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ id: "new", kind: "message", text: "yes" });
    expect(ids()).toEqual([]);
  });

  it("tells the caller when the device has no room, and sends nothing it could not mark", async () => {
    put("a");
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(put("b")).toBe(false);
    const send = vi.fn(async (): Promise<SendResult> => ({ done: true }));
    start(send);
    await vi.advanceTimersByTimeAsync(0);
    expect(send).not.toHaveBeenCalled();
    full.mockRestore();
    kick();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual([]);
  });

  it("sends nothing once the user signed out", async () => {
    const send = vi.fn(async (): Promise<SendResult> => ({ again: true }));
    start(send);
    stop();
    put("a");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
    clearWaiting();
    expect(ids()).toEqual([]);
  });
});
