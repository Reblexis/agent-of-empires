// @vitest-environment jsdom
//
// docs/guides/web/terminal.md, "Multiple devices": the browser you use last controls the pane's size.

import type { RefObject } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveTerminalView } from "../LiveTerminalView";
import { makeSession } from "./fixtures";

const pointer = vi.hoisted(() => ({ coarse: false }));

vi.mock("../../lib/token", () => ({ getToken: () => null }));
vi.mock("../../lib/deviceBinding", () => ({ getOrCreateDeviceBindingSecret: () => "test-secret" }));
vi.mock("../../hooks/useIsCoarsePointer", () => ({ useIsCoarsePointer: () => pointer.coarse }));
vi.mock("../../hooks/useMobileKeyboard", () => ({
  useMobileKeyboard: () => ({ keyboardHeight: 0, keyboardOpen: false }),
}));
vi.mock("../../lib/api", () => ({
  ensureSession: async () => ({ ok: true, message: null }),
  ensureTerminal: async () => ({ ok: true, message: null }),
  pasteImage: vi.fn(),
  isStartRefusal: () => false,
  reportTelemetrySeen: vi.fn(),
}));
vi.mock("../MobileLiveTerminal", () => ({
  MobileLiveTerminal: ({ inputRef }: { inputRef: RefObject<HTMLTextAreaElement | null> }) => (
    <textarea aria-label="Live terminal input" ref={inputRef} />
  ),
}));

class FakeWS {
  static sockets: FakeWS[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  sent: string[] = [];
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  constructor() {
    FakeWS.sockets.push(this);
  }
  send(d: unknown) {
    if (typeof d === "string") this.sent.push(d);
  }
  close() {
    this.readyState = FakeWS.CLOSED;
  }
  claims() {
    return this.sent.filter((d) => JSON.parse(d).type === "claim").length;
  }
}

beforeEach(() => {
  FakeWS.sockets.length = 0;
  vi.stubGlobal("WebSocket", FakeWS);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openWith(hasFocus: boolean) {
  vi.spyOn(document, "hasFocus").mockReturnValue(hasFocus);
  const view = render(<LiveTerminalView session={makeSession({ id: "s" })} />);
  await waitFor(() => expect(FakeWS.sockets).toHaveLength(1));
  const ws = FakeWS.sockets[0]!;
  act(() => {
    ws.readyState = FakeWS.OPEN;
    ws.onopen?.({} as Event);
    ws.onmessage?.({ data: JSON.stringify({ type: "size_owner", is_owner: false }) } as MessageEvent);
  });
  return { ws, view };
}

describe("LiveTerminalView size owner", () => {
  it("the terminal fits the panel you are looking at, not the phone that opened it before", async () => {
    const cases = [
      // [pointer, window has focus on open, claims after open, after the window comes to the front, after a press]
      { coarse: false, focused: true, open: 1, front: 1, press: 1 },
      { coarse: false, focused: false, open: 0, front: 1, press: 1 },
      // A phone takes the size only by being used.
      { coarse: true, focused: true, open: 0, front: 0, press: 1 },
    ];
    for (const c of cases) {
      pointer.coarse = c.coarse;
      FakeWS.sockets.length = 0;
      const { ws, view } = await openWith(c.focused);
      expect(ws.claims(), `open ${JSON.stringify(c)}`).toBe(c.open);
      // Each step starts with the phone holding the size again.
      const phoneTakesIt = () =>
        act(() => {
          ws.onmessage?.({ data: JSON.stringify({ type: "size_owner", is_owner: false }) } as MessageEvent);
          ws.sent.length = 0;
        });
      phoneTakesIt();
      act(() => void window.dispatchEvent(new Event("focus")));
      expect(ws.claims(), `front ${JSON.stringify(c)}`).toBe(c.front);
      phoneTakesIt();
      fireEvent.pointerDown(view.container.querySelector("[data-term]")!);
      expect(ws.claims(), `press ${JSON.stringify(c)}`).toBe(c.press);
      view.unmount();
    }
  });
});
