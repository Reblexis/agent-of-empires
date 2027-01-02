// @vitest-environment jsdom

import type { RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LiveTerminalView } from "../LiveTerminalView";
import { HIDDEN_INPUT_SENTINEL } from "../../lib/hiddenInputDiff";
import { toastBus } from "../../lib/toastBus";
import { waitingRows } from "../../lib/waitingQueue";
import { makeSession } from "./fixtures";

const live = vi.hoisted(() => ({
  state: {
    connected: true,
    disconnectedLong: false,
    reconnecting: false,
    retryCount: 0,
    retryCountdown: 0,
    frame: null,
    reading: false,
    isOwner: true,
    transport: null,
    stats: { frames: 0, patches: 0, wireBytes: 0, resyncs: 0 },
  },
  sendData: vi.fn<(data: string) => boolean>(),
  sendPaste: vi.fn<(text: string, submit: boolean) => boolean>(),
  reaches: vi.fn(() => true),
  claimSize: vi.fn(),
}));

vi.mock("../../hooks/useLiveTerminal", () => ({
  useLiveTerminal: () => ({ ...live, maxRetries: 5, manualReconnect: vi.fn(), claim: vi.fn() }),
}));
vi.mock("../../hooks/useIsCoarsePointer", () => ({ useIsCoarsePointer: () => true }));
vi.mock("../../hooks/useMobileKeyboard", () => ({
  useMobileKeyboard: () => ({ keyboardHeight: 0, keyboardOpen: false }),
}));
vi.mock("../../lib/api", () => ({
  ensureSession: async () => ({ ok: true, message: null }),
  ensureTerminal: async () => true,
  pasteImage: vi.fn(),
}));
vi.mock("../MobileLiveTerminal", () => ({
  MobileLiveTerminal: ({
    inputRef,
    sendData,
  }: {
    inputRef: RefObject<HTMLTextAreaElement | null>;
    sendData: (data: string) => boolean;
  }) => (
    <textarea
      aria-label="Live terminal input"
      ref={inputRef}
      onKeyDown={(e) => sendData(e.key === "Enter" ? "\r" : e.key)}
    />
  ),
}));

afterEach(() => {
  cleanup();
  toastBus.handler = null;
  live.state.isOwner = true;
  live.state.connected = true;
  live.state.disconnectedLong = false;
  live.reaches.mockReturnValue(true);
  localStorage.clear();
});

async function openCompose(sessionId: string, delivered: boolean) {
  live.sendPaste.mockReset().mockReturnValue(delivered);
  const error = vi.fn();
  toastBus.handler = { push: vi.fn(), error, info: vi.fn(), openLink: vi.fn() };
  render(<LiveTerminalView session={makeSession({ id: sessionId })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Compose" }));
  const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
  fireEvent.input(text, { target: { value: "ship it" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  return { error, text };
}

describe("LiveTerminalView compose", () => {
  it("sends the draft as a submitting paste and leaves the terminal input unfocused", async () => {
    const { error } = await openCompose("compose-ok", true);
    expect(live.sendPaste).toHaveBeenCalledWith("ship it", true);
    expect(screen.queryByRole("dialog", { name: "Compose" })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(error).not.toHaveBeenCalled();
  });

  it("stops the hidden input shadowing text typed before the compose send", async () => {
    live.sendPaste.mockReset().mockReturnValue(true);
    render(<LiveTerminalView session={makeSession({ id: "compose-shadow" })} />);
    const input = await screen.findByLabelText<HTMLTextAreaElement>("Live terminal input");
    input.value = `${HIDDEN_INPUT_SENTINEL}abc`;
    fireEvent.click(screen.getByRole("button", { name: "Compose" }));
    fireEvent.input(screen.getByLabelText("Message"), { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(input.value).toBe(HIDDEN_INPUT_SENTINEL);
  });

  it("toasts an undelivered paste and keeps the sheet and draft", async () => {
    live.state.isOwner = false;
    const { error, text } = await openCompose("compose-refused", false);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("queue is full"));
    expect(screen.getByRole("dialog", { name: "Compose" })).toBeTruthy();
    expect(text.value).toBe("ship it");
  });

  it("without a connection a key opens the box, and the text waits as one message that can be taken back", async () => {
    live.state.connected = false;
    live.state.disconnectedLong = true;
    live.reaches.mockReturnValue(false);
    live.sendData.mockReset();
    live.sendPaste.mockReset();
    const view = () => render(<LiveTerminalView session={makeSession({ id: "compose-offline" })} />);
    const first = view();
    const input = await screen.findByLabelText("Live terminal input");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("dialog", { name: "Compose" })).toBeNull();
    fireEvent.keyDown(input, { key: "s" });
    const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
    expect(text.value).toBe("s");
    fireEvent.input(text, { target: { value: "ship it" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(live.sendData).not.toHaveBeenCalled();
    expect(live.sendPaste).not.toHaveBeenCalled();
    expect(waitingRows()).toMatchObject([{ kind: "terminal", session_id: "compose-offline", text: "ship it" }]);
    first.unmount();

    view();
    expect((await screen.findByTestId("for-you-sent")).textContent).toMatch(/^Waiting/);
    fireEvent.click(screen.getByText("Change"));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("ship it");
    expect(waitingRows()).toEqual([]);
  });

  it("a socket that is open but dead counts as no connection", async () => {
    live.reaches.mockReturnValue(false);
    await openCompose("compose-half-dead", true);
    expect(live.sendPaste).not.toHaveBeenCalled();
    expect(waitingRows()).toMatchObject([{ kind: "terminal", text: "ship it" }]);
  });
});
