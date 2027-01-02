// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyPatch, frameLines, useLiveTerminal } from "./useLiveTerminal";
import { forgetAllScreens } from "../lib/screenCache";
import { retryDelayMs } from "../lib/wsBackoff";

vi.mock("../lib/token", () => ({ getToken: () => null }));
vi.mock("../lib/deviceBinding", () => ({ getOrCreateDeviceBindingSecret: () => "test-secret" }));

class FakeWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static sockets: FakeWS[] = [];
  readyState = FakeWS.CONNECTING;
  binaryType = "blob";
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  sent: Array<string | Uint8Array> = [];
  constructor() {
    FakeWS.sockets.push(this);
  }
  send(data: string | ArrayBufferLike | ArrayBufferView) {
    this.sent.push(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
  }
  close() {
    this.readyState = FakeWS.CLOSED;
  }
  /** `answered`: the server's two replies (to the claim, to the resize) that end the wait for the pane's size. */
  open(answered = true) {
    this.readyState = FakeWS.OPEN;
    act(() => this.onopen?.({} as Event));
    if (!answered) return;
    this.deliver({ type: "size_owner", is_owner: false });
    this.deliver({ type: "size_owner", is_owner: false });
  }
  deliver(payload: unknown) {
    act(() => this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent));
  }
  json() {
    return this.sent
      .filter((d): d is string => typeof d === "string")
      .map((d) => JSON.parse(d) as Record<string, unknown>);
  }
  bytes() {
    return this.sent.filter((d): d is Uint8Array => d instanceof Uint8Array).map((b) => new TextDecoder().decode(b));
  }
}

beforeEach(() => {
  forgetAllScreens();
  FakeWS.sockets.length = 0;
  vi.stubGlobal("WebSocket", FakeWS);
});

/** Render the hook and return it with its (optionally opened) socket. */
function mount(openSocket = true) {
  const hook = renderHook(() => useLiveTerminal("s1", "live-ws"));
  const ws = FakeWS.sockets[0]!;
  if (openSocket) ws.open();
  return { ...hook, ws };
}

const meta = { rows: 3, history: 5, cursor: null, altScreen: false, mouse: false, mouseSgr: false, pane0: null };
const frame = (seq: number, content: string) => ({ type: "frame", seq, content, ...meta });
const patch = (seq: number, base: number, lines: [number, string][], shift = 0) => ({
  type: "patch",
  seq,
  base,
  shift,
  lines,
  ...meta,
});

describe("row patches", () => {
  it("advertises patch support and applies a patch onto the held frame", () => {
    const { result, ws } = mount();
    expect(ws.json().find((m) => m.type === "caps")).toMatchObject({ patch: true });

    ws.deliver(frame(1, "a\nb\nc\n"));
    ws.deliver({ ...patch(2, 1, [[2, "d"]], 1), history: 6, cursor: { x: 0, y: 2 } });
    expect(result.current.state.frame).toMatchObject({
      lines: ["b", "c", "d"],
      content: "b\nc\nd\n",
      history: 6,
      seq: 2,
    });
    expect(result.current.state.stats).toMatchObject({ frames: 1, patches: 1, resyncs: 0 });
  });

  it("requests one resync and ignores patches until a full frame lands", () => {
    const { result, ws } = mount();
    ws.deliver(frame(1, "a\nb\nc\n"));
    ws.deliver(patch(8, 7, [[0, "z"]]));
    ws.deliver(patch(9, 7, [[0, "z"]]));
    expect(result.current.state.frame?.lines).toEqual(["a", "b", "c"]);
    expect(ws.json().filter((m) => m.type === "resync")).toHaveLength(1);

    ws.deliver(frame(10, "x\ny\nz\n"));
    expect(result.current.state.stats.resyncs).toBe(1);
    ws.deliver(patch(11, 10, [[1, "Y"]]));
    expect(result.current.state.frame?.lines).toEqual(["x", "Y", "z"]);
  });

  it.each([
    ["a\nb\n", ["a", "b"]],
    ["a\n\n", ["a", ""]],
    ["", [""]],
  ])("frameLines(%j)", (content, expected) => {
    expect(frameLines(content)).toEqual(expected);
  });

  it.each<[string[], number, [number, string][], string[]]>([
    [["a", "b", "c"], 0, [[1, "B"]], ["a", "B", "c"]],
    [
      ["a", "b", "c"],
      2,
      [
        [1, "x"],
        [2, "y"],
      ],
      ["c", "x", "y"],
    ],
    [["a", "b"], 9, [], ["", ""]],
    [
      ["a", "b"],
      0,
      [
        [5, "q"],
        [-1, "r"],
      ],
      ["a", "b"],
    ],
  ])("applyPatch(%j, shift %i)", (prev, shift, changed, expected) => {
    expect(applyPatch(prev, shift, changed)).toEqual(expected);
  });
});

describe("mouse forwarding", () => {
  it.each([
    ["SGR wheel", (h: ReturnType<typeof useLiveTerminal>) => h.forwardWheel(true, true, 3, 3), ["\x1b[<64;3;3M"]],
    ["legacy X10 wheel", (h: ReturnType<typeof useLiveTerminal>) => h.forwardWheel(false, false, 3, 3), ["\x1b[Ma##"]],
    [
      "SGR press, drag, release",
      (h: ReturnType<typeof useLiveTerminal>) => {
        h.forwardButton(0, false, false, true, 4, 2);
        h.forwardButton(0, false, true, true, 5, 2);
        h.forwardButton(0, true, false, true, 6, 2);
      },
      ["\x1b[<0;4;2M", "\x1b[<32;5;2M", "\x1b[<0;6;2m"],
    ],
  ])("sends %s bytes, and nothing on a closed socket", (_label, send, expected) => {
    const { result, ws } = mount();
    ws.sent.length = 0;
    act(() => send(result.current));
    expect(ws.bytes()).toEqual(expected);

    ws.readyState = FakeWS.CLOSED;
    ws.sent.length = 0;
    act(() => send(result.current));
    expect(ws.bytes()).toEqual([]);
  });

  it("surfaces altScreen / mouse / mouseSgr / pane0 from frames", () => {
    const { result, ws } = mount();
    const pane0 = { cols: 40, rows: 24, left: 0, top: 1 };
    ws.deliver({ ...frame(1, "x\n"), altScreen: true, mouse: true, mouseSgr: false, pane0 });
    expect(result.current.state.frame).toMatchObject({ altScreen: true, mouse: true, mouseSgr: false, pane0 });
  });
});

describe("clipboard", () => {
  it("delivers every event, even repeated text, to the latest callback without reconnecting", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useLiveTerminal("s", "live-ws", cb), { initialProps: { cb: first } });
    const ws = FakeWS.sockets[0]!;
    ws.deliver({ type: "clipboard", text: "same" });
    rerender({ cb: second });
    ws.deliver({ type: "clipboard", text: "same" });
    ws.deliver({ type: "clipboard", text: "same" });
    expect(FakeWS.sockets).toHaveLength(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });
});

describe("reconnect", () => {
  it("replays the desired grid, window and cadence on the new socket", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      act(() => {
        result.current.sendResize(100, 30);
        result.current.setWindow(500);
        result.current.setCadence(false);
      });
      ws.readyState = FakeWS.CLOSED;
      act(() => ws.onclose?.(new CloseEvent("close", { code: 1006 })));
      act(() => vi.advanceTimersByTime(1_000));
      const next = FakeWS.sockets[1]!;
      next.open();
      expect(next.json()).toEqual(
        expect.arrayContaining([
          { type: "resize", cols: 100, rows: 30 },
          { type: "window", lines: 500 },
          { type: "cadence", fast: false },
        ]),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe("scrollback copy", () => {
  it("leaves no empty space above a finished reply: a download held back by the limit starts once the session is quiet", () => {
    // Viktor, 7 Dec 2026: "why is there still these empty spaces". A reply's last burst dropped the copy less than
    // 2 s after the previous download; the retry waited for a next frame, and an idle session sends none.
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      act(() => result.current.setWindow(6));
      const windows = () =>
        ws
          .json()
          .filter((m) => m.type === "window")
          .map((m) => m.lines);
      const body = (from: number, n: number) => Array.from({ length: n }, (_, i) => `l${from + i}\n`).join("");
      const live = (seq: number, history: number) => ({
        ...frame(seq, `${body(history - 3, 3)}a\nb\nc\n`),
        history,
      });
      ws.deliver(live(1, 100));
      expect(windows()).toEqual([6, 4000]);
      ws.deliver({ ...frame(2, `${body(0, 100)}a\nb\nc\n`), history: 100 });
      expect(windows()).toEqual([6, 4000, 6]);
      // The reply's last burst: more lines than a frame covers, right after the download.
      act(() => vi.advanceTimersByTime(500));
      ws.deliver(live(3, 200));
      expect(windows()).toEqual([6, 4000, 6]);
      // Nothing more arrives.
      act(() => vi.advanceTimersByTime(2_000));
      expect(windows()).toEqual([6, 4000, 6, 4000]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe("size owner", () => {
  it("claims a vacant size lock and tracks its verdict", () => {
    const { result, ws } = mount();
    expect(result.current.state).toMatchObject({ isOwner: false });
    expect(ws.json()).toContainEqual({ type: "claim_if_vacant" });

    ws.deliver({ type: "size_owner", is_owner: false });
    expect(result.current.state).toMatchObject({ isOwner: false });
    ws.deliver({ type: "size_owner", is_owner: true });
    expect(result.current.state.isOwner).toBe(true);
  });

  it("another device never blocks typing or queues it for a later takeover", () => {
    const { result, ws } = mount();
    for (const owner of [false, true, false]) {
      ws.deliver({ type: "size_owner", is_owner: owner });
      act(() => expect(result.current.sendData(owner ? "y" : "x")).toBe(true));
    }
    expect(ws.bytes()).toEqual(["x", "y", "x"]);
  });

  it("the terminal fits the panel you are looking at: using it takes the size from a phone that holds it", () => {
    // 6 Dec 2026: a laptop panel of ~1000 px drew 24b45294 at 41 columns because his phone held the size lock.
    const { result, ws } = mount();
    ws.deliver({ type: "size_owner", is_owner: false });
    act(() => result.current.sendResize(122, 44));
    const claims = () => ws.json().filter((m) => m.type === "claim").length;
    act(() => void result.current.sendData("x"));
    expect(claims()).toBe(1);
    // Once per hand-over: more keys before the verdict, or after it, claim nothing more.
    act(() => void result.current.sendPaste("y", false));
    ws.deliver({ type: "size_owner", is_owner: true });
    act(() => {
      result.current.sendData("z");
      result.current.claimSize();
    });
    expect(claims()).toBe(1);
    // The phone takes it back; the next use here claims again.
    ws.deliver({ type: "size_owner", is_owner: false });
    act(() => result.current.claimSize());
    expect(claims()).toBe(2);
  });

  it("sends connected input without waiting for a size-owner verdict", () => {
    const { result, ws } = mount();
    act(() => {
      expect(result.current.sendData("first")).toBe(true);
      expect(result.current.sendPaste("two\nlines", true)).toBe(true);
    });
    expect(ws.bytes()).toEqual(["first"]);
    expect(ws.json()).toContainEqual({ type: "paste", text: "two\nlines", submit: true });
  });

  it("flushes input once in order on connect even when another device owns the size", () => {
    const { result, ws } = mount(false);
    act(() => {
      expect(result.current.sendData("a")).toBe(true);
      expect(result.current.sendPaste("two\nlines", true)).toBe(true);
    });
    ws.open();
    const input = ws.sent.slice(-2).map((d) => (typeof d === "string" ? JSON.parse(d) : new TextDecoder().decode(d)));
    expect(input).toEqual(["a", { type: "paste", text: "two\nlines", submit: true }]);
    ws.deliver({ type: "size_owner", is_owner: false });
    ws.deliver({ type: "size_owner", is_owner: true });
    act(() => expect(result.current.sendPaste("late", false)).toBe(true));
    expect(ws.bytes()).toEqual(["a"]);
    expect(ws.json().filter((m) => m.type === "paste")).toEqual([
      { type: "paste", text: "two\nlines", submit: true },
      { type: "paste", text: "late", submit: false },
    ]);
  });

  it("drops keys typed for a screen of more than three seconds ago instead of typing them into a new one", () => {
    vi.useFakeTimers();
    const { result, ws } = mount(false);
    act(() => expect(result.current.sendData("a")).toBe(true));
    expect(result.current.reaches()).toBe(false);
    act(() => void vi.advanceTimersByTime(3_001));
    act(() => expect(result.current.sendData("b")).toBe(false));
    ws.open();
    expect(ws.bytes()).toEqual([]);
    expect(result.current.reaches()).toBe(true);
    // The heartbeat stops while the socket still says open: what is sent now would go nowhere.
    ws.deliver({ type: "hb" });
    act(() => void vi.advanceTimersByTime(5_000));
    expect(result.current.reaches()).toBe(false);
    vi.useRealTimers();
  });

  it("bounds disconnected input and discards it when switching sessions", () => {
    const { result, rerender } = renderHook(({ id }) => useLiveTerminal(id), { initialProps: { id: "old" } });
    act(() => {
      expect(result.current.sendData("x".repeat(64 * 1024))).toBe(true);
      expect(result.current.sendData("overflow")).toBe(false);
    });
    rerender({ id: "new" });
    const next = FakeWS.sockets[1]!;
    next.open();
    expect(next.bytes()).toEqual([]);
    act(() => expect(result.current.sendData("new-session")).toBe(true));
    expect(next.bytes()).toEqual(["new-session"]);
  });

  it("keeps reporting its grid without stealing the size lock", () => {
    const { result, ws } = mount();
    ws.deliver({ type: "size_owner", is_owner: false });
    ws.sent.length = 0;
    act(() => result.current.sendResize(52, 20));
    expect(ws.json()).toEqual([{ type: "resize", cols: 52, rows: 20 }]);
  });

  it("ignores a superseded socket closing after its replacement owns the pane", () => {
    const { result, ws } = mount();
    ws.readyState = FakeWS.CLOSED;
    act(() => window.dispatchEvent(new Event("online")));
    const replacement = FakeWS.sockets[1]!;
    replacement.open();
    replacement.deliver({ type: "size_owner", is_owner: true });
    act(() => ws.onclose?.(new CloseEvent("close")));
    expect(result.current.state).toMatchObject({ isOwner: true });
  });

  it("resets ownership when the active socket closes", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      ws.deliver({ type: "size_owner", is_owner: true });
      act(() => ws.onclose?.(new CloseEvent("close")));
      expect(result.current.state).toMatchObject({ isOwner: false });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it("flags a dead pane on close 4001 without redialing, and clears it when a socket opens again", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      ws.readyState = FakeWS.CLOSED;
      act(() => ws.onclose?.(new CloseEvent("close", { code: 4001 })));
      expect(result.current.state).toMatchObject({ paneDead: true, reconnecting: false });
      act(() => vi.advanceTimersByTime(60_000));
      expect(FakeWS.sockets).toHaveLength(1);

      act(() => result.current.manualReconnect());
      FakeWS.sockets[1]!.open();
      expect(result.current.state.paneDead).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  // Viktor, 14 Nov 2026: the terminal "sometimes doesnt allow me to enter ... and i have to click differet tab and
  // back and it shows reconnecing". docs/guides/web/terminal.md, "Reconnect".
  it("a renamed session redials at once with no banner, and keys typed meanwhile arrive in order", () => {
    const { result, ws } = mount();
    ws.readyState = FakeWS.CLOSED;
    act(() => ws.onclose?.(new CloseEvent("close", { code: 4002 })));
    expect(FakeWS.sockets).toHaveLength(2);
    expect(result.current.state).toMatchObject({ connected: true, reconnecting: false, disconnectedLong: false });

    act(() => {
      result.current.sendData("a");
      result.current.sendData("b");
    });
    const replacement = FakeWS.sockets[1]!;
    replacement.open();
    expect(replacement.bytes()).toEqual(["a", "b"]);
  });

  it("redials a connection that went silent past the heartbeat window", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      ws.deliver({ type: "hb" });
      act(() => vi.advanceTimersByTime(9_000));
      expect(FakeWS.sockets).toHaveLength(1);
      act(() => vi.advanceTimersByTime(4_000));
      expect(ws.readyState).toBe(FakeWS.CLOSED);
      expect(FakeWS.sockets).toHaveLength(2);
      expect(result.current.state.connected).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("keeps a connection whose heartbeats keep arriving, and one to a server that sends none", () => {
    vi.useFakeTimers();
    try {
      const { ws, unmount } = mount();
      for (let i = 0; i < 10; i += 1) {
        ws.deliver({ type: "hb" });
        act(() => vi.advanceTimersByTime(3_000));
      }
      expect(FakeWS.sockets).toHaveLength(1);
      unmount();

      FakeWS.sockets.length = 0;
      mount();
      act(() => vi.advanceTimersByTime(120_000));
      expect(FakeWS.sockets).toHaveLength(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("checks for a dead connection the moment the tab becomes visible", () => {
    vi.useFakeTimers();
    try {
      const { ws } = mount();
      ws.deliver({ type: "hb" });
      vi.setSystemTime(Date.now() + 60_000);
      act(() => document.dispatchEvent(new Event("visibilitychange")));
      expect(ws.readyState).toBe(FakeWS.CLOSED);
      act(() => vi.advanceTimersByTime(250));
      expect(FakeWS.sockets).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("abandons a connection attempt that has not opened within 8 seconds", () => {
    vi.useFakeTimers();
    try {
      const { ws } = mount(false);
      act(() => vi.advanceTimersByTime(8_500));
      expect(ws.readyState).toBe(FakeWS.CLOSED);
      expect(FakeWS.sockets).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("never gives up on a network failure", () => {
    vi.useFakeTimers();
    try {
      const { result } = mount();
      for (let i = 0; i < 20; i += 1) {
        const current = FakeWS.sockets[FakeWS.sockets.length - 1]!;
        current.readyState = FakeWS.CLOSED;
        act(() => current.onclose?.(new CloseEvent("close", { code: 1006 })));
        act(() => vi.advanceTimersByTime(retryDelayMs(i + 1)));
      }
      expect(FakeWS.sockets).toHaveLength(21);
      expect(result.current.state).toMatchObject({ gaveUp: false, paneDead: false });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("stops after seven refusals in a row and offers a restart", () => {
    vi.useFakeTimers();
    try {
      const { result } = mount();
      for (let i = 0; i < 7; i += 1) {
        const current = FakeWS.sockets[FakeWS.sockets.length - 1]!;
        current.readyState = FakeWS.CLOSED;
        act(() => current.onclose?.(new CloseEvent("close", { code: 1013 })));
        act(() => vi.advanceTimersByTime(retryDelayMs(i + 1)));
      }
      act(() => vi.advanceTimersByTime(60_000));
      expect(FakeWS.sockets).toHaveLength(7);
      expect(result.current.state).toMatchObject({ gaveUp: true, reconnecting: false });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("shows no banner for a drop that heals within a second", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      ws.readyState = FakeWS.CLOSED;
      act(() => ws.onclose?.(new CloseEvent("close", { code: 1006 })));
      expect(result.current.state).toMatchObject({ reconnecting: true, disconnectedLong: false });
      act(() => vi.advanceTimersByTime(250));
      FakeWS.sockets[1]!.open();
      act(() => vi.advanceTimersByTime(5_000));
      expect(result.current.state).toMatchObject({ connected: true, disconnectedLong: false });

      const second = FakeWS.sockets[1]!;
      second.readyState = FakeWS.CLOSED;
      act(() => second.onclose?.(new CloseEvent("close", { code: 1006 })));
      act(() => vi.advanceTimersByTime(250));
      act(() => vi.advanceTimersByTime(1_000));
      expect(result.current.state).toMatchObject({ connected: false, disconnectedLong: true });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("keeps retrying other closes without flagging a dead pane", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = mount();
      act(() => ws.onclose?.(new CloseEvent("close", { code: 1006 })));
      expect(result.current.state).toMatchObject({ paneDead: false, reconnecting: true });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

// docs/guides/web/terminal.md, "Switching sessions".
describe("remembered screens", () => {
  it("switching back to a session shows its last screen before the socket opens", () => {
    const hook = renderHook(({ id }) => useLiveTerminal(id, "live-ws"), {
      initialProps: { id: "a" },
    });
    FakeWS.sockets.at(-1)!.open();
    FakeWS.sockets.at(-1)!.deliver(frame(1, "session a\n$ \n"));
    const shownA = hook.result.current.state.frame!.content;
    hook.rerender({ id: "b" });
    expect(hook.result.current.state.frame).toBeNull();
    hook.rerender({ id: "a" });
    expect(hook.result.current.state.connected).toBe(false);
    expect(hook.result.current.state.frame?.content).toBe(shownA);
  });

  it("a patch never lands on a remembered screen; the new socket resyncs first", () => {
    const hook = renderHook(({ id }) => useLiveTerminal(id, "live-ws"), {
      initialProps: { id: "a" },
    });
    FakeWS.sockets.at(-1)!.open();
    FakeWS.sockets.at(-1)!.deliver(frame(1, "a\nb\nc\n"));
    hook.rerender({ id: "b" });
    hook.rerender({ id: "a" });
    const ws = FakeWS.sockets.at(-1)!;
    ws.open();
    ws.deliver(patch(2, 1, [[0, "z"]]));
    expect(hook.result.current.state.frame?.lines).toEqual(["a", "b", "c"]);
    expect(ws.json().filter((m) => m.type === "resync")).toHaveLength(1);
  });

  it("a paired shell remembers its own screen, not the agent's", () => {
    const hook = renderHook(({ id, path }) => useLiveTerminal(id, path), {
      initialProps: { id: "a", path: "live-ws" },
    });
    FakeWS.sockets.at(-1)!.open();
    FakeWS.sockets.at(-1)!.deliver(frame(1, "agent\n"));
    hook.rerender({ id: "a", path: "terminal/live-ws?index=0" });
    expect(hook.result.current.state.frame).toBeNull();
  });
});

// Viktor, 19 Nov 2026: "just now the loading is a bit weird and sometimmes it doesnt format correctly cutting at
// half etc". A session last shown in a narrower window streamed its first screen at that old size, then was resized.
describe("loading is a bit weird, formatted wrong and cut at half: the first screen waits for the pane's size", () => {
  const sized = (seq: number, rows: number) => ({ ...frame(seq, `screen ${seq}\n`), rows });
  function openWithGrid() {
    const mounted = mount(false);
    act(() => mounted.result.current.sendResize(121, 46));
    mounted.ws.open(false);
    return mounted;
  }

  it("holds a screen at the pane's old size until the resize is answered, then shows the resized one", () => {
    const { result, ws } = openWithGrid();
    ws.deliver({ type: "size_owner", is_owner: true });
    ws.deliver(sized(1, 31));
    expect(result.current.state.frame).toBeNull();
    ws.deliver({ type: "size_owner", is_owner: true });
    expect(result.current.state.frame).toBeNull();
    ws.deliver(sized(2, 46));
    expect(result.current.state.frame).toMatchObject({ seq: 2, rows: 46 });
  });

  it("shows the screen as it is once another device turns out to control the size", () => {
    const { result, ws } = openWithGrid();
    ws.deliver({ type: "size_owner", is_owner: false });
    ws.deliver(sized(1, 31));
    expect(result.current.state.frame).toBeNull();
    ws.deliver({ type: "size_owner", is_owner: false });
    expect(result.current.state.frame).toMatchObject({ seq: 1, rows: 31 });
  });

  it("never waits longer than 0.6 s", () => {
    vi.useFakeTimers();
    try {
      const { result, ws } = openWithGrid();
      ws.deliver(sized(1, 31));
      act(() => void vi.advanceTimersByTime(590));
      expect(result.current.state.frame).toBeNull();
      act(() => void vi.advanceTimersByTime(20));
      expect(result.current.state.frame).toMatchObject({ seq: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a remembered screen drawn at another size", () => {
  const sized = (seq: number, rows: number) => ({ ...frame(seq, `screen ${seq}\n`), rows });
  function showAt(hook: { result: { current: ReturnType<typeof useLiveTerminal> } }, cols: number, rows: number) {
    act(() => hook.result.current.sendResize(cols, rows));
    const ws = FakeWS.sockets.at(-1)!;
    ws.open(false);
    ws.deliver({ type: "size_owner", is_owner: true });
    ws.deliver({ type: "size_owner", is_owner: true });
    ws.deliver(sized(1, rows));
  }

  it("does not stand in after the window changed size; the same size still shows at once", () => {
    const first = renderHook(({ id }) => useLiveTerminal(id, "live-ws"), { initialProps: { id: "a" } });
    showAt(first, 70, 31);
    expect(first.result.current.state.frame).toMatchObject({ rows: 31, grid: { cols: 70, rows: 31 } });
    first.unmount();

    const same = renderHook(() => useLiveTerminal("a", "live-ws"));
    expect(same.result.current.state.frame).toMatchObject({ rows: 31 });
    // The terminal measures itself in the wider window: the 70-column picture comes down.
    act(() => same.result.current.sendResize(121, 46));
    expect(same.result.current.state.frame).toBeNull();
    same.unmount();

    const later = renderHook(() => useLiveTerminal("a", "live-ws"));
    expect(later.result.current.state.frame).toBeNull();
  });
});
