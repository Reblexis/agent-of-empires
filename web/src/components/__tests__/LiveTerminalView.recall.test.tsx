// @vitest-environment jsdom
//
// Viktor, 2026-11-19: "i feel like a loading animation would be better". Opening a session shows a loading
// animation until the live screen arrives, never an older picture; the remembered screen is laid out underneath so
// the reading position holds (docs/guides/web/terminal.md, "Switching sessions").

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  forgetAllScreens,
  forgetPageOnly,
  keepScreens,
  noteGrid,
  recallWhole,
  rememberHistory,
  rememberScreen,
  restoreScreens,
  screenKey,
} from "../../lib/screenCache";
import { LiveTerminalView } from "../LiveTerminalView";
import { makeSession } from "./fixtures";

let ensure: () => Promise<unknown> = () => new Promise(() => {});
vi.mock("../../lib/api", () => ({
  NO_ANSWER: "no_answer",
  // The session is still being ensured for the whole test.
  ensureSession: () => ensure(),
  ensureTerminal: () => new Promise(() => {}),
  pasteImage: vi.fn(),
  isStartRefusal: () => false,
  reportTelemetrySeen: vi.fn(),
}));
vi.mock("../../hooks/useWebSettings", () => ({
  useWebSettings: () => ({
    settings: { mobileFontSize: 14, desktopFontSize: 14 },
    update: vi.fn(),
  }),
}));

beforeEach(() => {
  forgetAllScreens();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => cleanup());

const session = makeSession({ id: "sess-1" });

describe("LiveTerminalView remembered screen", () => {
  it("shows a loading animation over the remembered screen while the session is being started", () => {
    rememberScreen(screenKey("sess-1", "live-ws"), {
      content: "remembered screen text\n❯ \n",
      rows: 2,
      history: 0,
      cursor: null,
      altScreen: false,
      mouse: false,
      mouseSgr: false,
    });
    noteGrid("live-ws", { cols: 80, rows: 2 });
    render(<LiveTerminalView session={session} />);
    expect(screen.queryByText("Starting session...")).toBeNull();
    expect(document.body.textContent).toContain("remembered screen text");
    const loading = screen.getByRole("status", { name: "Loading session" });
    expect(loading.className).toContain("absolute inset-0");
    expect(loading.className).toContain("bg-[var(--term-bg)]");
  });

  it("shows the placeholder when nothing is remembered", () => {
    render(<LiveTerminalView session={session} />);
    expect(screen.getByText("Starting session...")).toBeTruthy();
    expect(screen.getByRole("status", { name: "Loading session" })).toBeTruthy();
  });

  it("without a connection a reopened page shows the whole kept terminal, drawn at any size, and no spinner", async () => {
    const line = (i: number) => `history ${i}`;
    rememberHistory(screenKey("sess-1", "live-ws"), {
      lines: Array.from({ length: 50 }, (_, i) => line(i)),
      history: 50,
    });
    rememberScreen(screenKey("sess-1", "live-ws"), {
      content: `${line(48)}\n${line(49)}\nthe prompt\n`,
      rows: 1,
      history: 50,
      seq: 7,
      grid: { cols: 200, rows: 1 },
      cursor: null,
      altScreen: false,
      mouse: false,
      mouseSgr: false,
    });
    await keepScreens();
    expect(recallWhole("sess-1", "live-ws")?.lines).toHaveLength(51);
    forgetPageOnly();
    expect(recallWhole("sess-1", "live-ws")).toBeUndefined();
    ensure = async () => ({ ok: false, error: "no_answer" });
    render(<LiveTerminalView session={session} />);
    expect(await screen.findByText(/nothing of this session is on this device/)).toBeTruthy();
    await act(() => restoreScreens());
    expect(screen.getByText("Last seen, not live")).toBeTruthy();
    expect(document.body.textContent).toContain("the prompt");
    expect(recallWhole("sess-1", "live-ws")).toMatchObject({ history: 50 });
    expect(screen.queryByRole("status", { name: "Loading session" })).toBeNull();
    expect(screen.getByText(/Write a message/)).toBeTruthy();
  });
});
