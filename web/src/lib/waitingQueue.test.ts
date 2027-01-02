// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearWaiting,
  enqueue,
  kick,
  onDelivered,
  resend,
  startSending,
  takeBack,
  waitingRows,
  type SendResult,
  type Waiting,
} from "./waitingQueue";

const put = (id: string, session_id = "s1", text = id) => enqueue({ id, kind: "message", session_id, text });
const ids = () => waitingRows().map((r) => r.id);
let stop = () => {};
let online = true;
const start = (send: (row: Waiting) => Promise<SendResult>) => {
  stop = startSending({ ready: async () => online, send });
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  online = true;
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe("messages waiting on the device", () => {
  it("keeps a message with no answer, then sends it by itself under the same id, in order per session", async () => {
    let answers = false;
    const tries: string[] = [];
    start(async (row) => {
      tries.push(row.id);
      if (!answers) throw new TypeError("network");
      return { done: true };
    });
    put("a");
    put("b");
    put("c", "s2");
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(tries).not.toContain("b");

    answers = true;
    tries.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tries).toEqual(["a", "b", "c"]);
    expect(ids()).toEqual([]);
  });

  it("is read back from the device half way through a try, and a try without an answer ends", async () => {
    put("a");
    expect(JSON.parse(localStorage.getItem("aoe.waiting")!)).toMatchObject([{ id: "a", text: "a" }]);
    const send = vi.fn(() => new Promise<SendResult>(() => {}));
    start(send);
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(localStorage.getItem("aoe.waiting")!)).toMatchObject([{ id: "a", tried_at: expect.any(String) }]);
    send.mockResolvedValue({ done: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ids()).toEqual([]);
  });

  it("can be taken back without a connection, but not once a try has started", async () => {
    online = false;
    const send = vi.fn(async (): Promise<SendResult> => ({ again: true }));
    start(send);
    put("a");
    put("b");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
    expect(takeBack("a")).toMatchObject({ text: "a" });
    online = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(send).toHaveBeenCalled();
    expect(takeBack("b")).toBeNull();
    expect(ids()).toEqual(["b"]);
  });

  it("keeps a refused answer's words without holding back later ones, and sends them as a message when asked", async () => {
    const sent: Waiting[] = [];
    const told = vi.fn();
    const quiet = onDelivered(told);
    start(async (row) => {
      sent.push(row);
      return row.kind === "answer" ? { refused: "card_closed" } : { done: true };
    });
    enqueue({
      id: "a",
      kind: "answer",
      session_id: "s1",
      text: "yes",
      card: { posted_at: "2027-01-02T10:00:00Z", line: "Merge it?", n: 3 },
    });
    put("b");
    await vi.advanceTimersByTimeAsync(0);
    expect(waitingRows()).toMatchObject([{ id: "a", text: "yes", state: "refused", why: "card_closed" }]);
    resend("a", "new");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toMatchObject({ id: "new", kind: "message", text: 'Re "Merge it?": yes' });
    expect(ids()).toEqual([]);
    expect(told.mock.calls.map(([row]) => row.id)).toEqual(["b", "new"]);
    quiet();
  });

  it("asks again while an earlier try may still arrive, then says it is not confirmed", async () => {
    const send = vi.fn(async (_row: Waiting): Promise<SendResult> => ({ unconfirmed: true }));
    start(send);
    put("a");
    await vi.advanceTimersByTimeAsync(50_000);
    expect(waitingRows()).toMatchObject([{ id: "a", state: "waiting" }]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(waitingRows()).toMatchObject([{ id: "a", state: "refused", why: "unconfirmed" }]);
    expect(new Set(send.mock.calls.map(([row]) => row.id))).toEqual(new Set(["a"]));
    send.mockResolvedValue({ done: true });
    resend("a", "new");
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.lastCall![0].id).toBe("new");
  });

  it("takes over what the old outbox of For you still held", async () => {
    const old = (id: string, state: string) => ({
      id,
      session_id: "s1",
      text: id,
      sent_at: "2027-01-02T10:00:00Z",
      state,
    });
    localStorage.setItem("aoe.forYouOutbox", JSON.stringify([old("a", "unknown"), old("b", "failed")]));
    online = false;
    start(async () => ({ done: true }));
    expect(waitingRows()).toMatchObject([
      { id: "a", state: "waiting" },
      { id: "b", state: "refused" },
    ]);
    expect(localStorage.getItem("aoe.forYouOutbox")).toBeNull();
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
