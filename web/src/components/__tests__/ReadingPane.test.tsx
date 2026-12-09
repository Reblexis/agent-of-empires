// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ReadingPane } from "../ReadingPane";
import { PHONE_VIEW_KEY, TerminalView } from "../TerminalView";
import type { SessionResponse } from "../../lib/types";

vi.mock("../LiveTerminalView", () => ({ LiveTerminalView: () => <div data-testid="live-terminal" /> }));
const coarse = vi.hoisted(() => ({ value: true }));
vi.mock("../../hooks/useIsCoarsePointer", () => ({ useIsCoarsePointer: () => coarse.value }));

const REPLY = "Fixed the bug.\n\n- one\n- two\n\n> **▶ NEEDS YOU**\n> Merge it?";
let reading: { available: boolean; messages: { role: string; text: string }[]; more?: boolean };
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  coarse.value = true;
  window.localStorage.clear();
  reading = {
    available: true,
    messages: [
      { role: "user", text: "fix the bug" },
      { role: "assistant", text: REPLY },
    ],
  };
  fetchSpy = vi.fn(async (url: string) => {
    const body = /\/reading(\?|$)/.test(url)
      ? reading
      : url.endsWith("/paste-image")
        ? { path: "/p/shot one.png" }
        : {};
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  });
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pane = () => render(<ReadingPane sessionId="s1" active onShowTerminal={vi.fn()} onUnavailable={vi.fn()} />);
const posted = (suffix: string) => fetchSpy.mock.calls.filter(([url]) => String(url).endsWith(suffix));

describe("the phone Read view", () => {
  it("shows the conversation as text, lists as lists and the closing box as a card", async () => {
    pane();
    await vi.waitFor(() => expect(screen.getByTestId("reading-user").textContent).toBe("fix the bug"));
    const reply = screen.getByTestId("reading-assistant");
    expect(reply.querySelectorAll("li")).toHaveLength(2);
    const box = screen.getByTestId("reading-box");
    expect(box.getAttribute("data-box")).toBe("answer");
    expect(box.textContent).toContain("Merge it?");
  });

  // Viktor, 6 Dec 2026: "i cannot scroll up form some reasonor like there is limit to how high can i scroll".
  it("cannot scroll up past a tight limit: scrolling to the top loads earlier messages and keeps the place", async () => {
    const all = Array.from({ length: 150 }, (_, i) => ({ role: "user", text: `m${i}` }));
    fetchSpy.mockImplementation(async (url: string) => {
      const count = Number(new URL(url, "http://x").searchParams.get("count") ?? 60);
      const body = { available: true, messages: all.slice(-count), more: count < all.length };
      return { ok: true, status: 200, json: async () => body, text: async () => "{}" };
    });
    pane();
    await vi.waitFor(() => expect(screen.getAllByTestId("reading-user")).toHaveLength(60));
    const scroller = screen.getByTestId("reading-scroller") as HTMLDivElement;
    let height = 6000;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 600 });
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    height = 12000;
    await vi.waitFor(() => expect(screen.getAllByTestId("reading-user")).toHaveLength(120));
    expect(screen.getAllByTestId("reading-user")[0]!.textContent).toBe("m30");
    // What was on screen stays where it was: the earlier messages went above it.
    expect(scroller.scrollTop).toBe(6000);
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    height = 15000;
    await vi.waitFor(() => expect(screen.getAllByTestId("reading-user")).toHaveLength(150));
    // Back at the start of the conversation: nothing more is asked for.
    const asked = fetchSpy.mock.calls.length;
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchSpy.mock.calls.slice(asked).some(([u]) => String(u).includes("count=210"))).toBe(false);
  });

  it("sends the typed message to the session and clears the box", async () => {
    pane();
    const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
    expect(screen.getByTestId("reading-send")).toHaveProperty("disabled", true);
    fireEvent.change(text, { target: { value: "  yes merge  " } });
    fireEvent.click(screen.getByTestId("reading-send"));
    await vi.waitFor(() => expect(posted("/send")).toHaveLength(1));
    expect(JSON.parse(posted("/send")[0]![1].body).message).toBe("yes merge");
    await vi.waitFor(() => expect(text.value).toBe(""));
  });

  it("keeps the message when sending fails", async () => {
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith("/send")
        ? { ok: false, status: 500, json: async () => ({ error: "x" }), text: async () => "{}" }
        : { ok: true, status: 200, json: async () => reading, text: async () => "{}" },
    );
    pane();
    const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(text, { target: { value: "hello" } });
    fireEvent.click(screen.getByTestId("reading-send"));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/not sent/));
    expect(text.value).toBe("hello");
  });

  it("Picture and a paste upload the image, show it in the box and send its path with the message", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    pane();
    fireEvent.change(screen.getByTestId("reading-picture-input"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
    const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
    const image = new File(["y"], "b.png", { type: "image/png" });
    fireEvent.paste(text, { clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => image }] } });
    await vi.waitFor(() =>
      expect(screen.getAllByTestId("pasted-image").map((c) => c.dataset.status)).toEqual(["ready", "ready"]),
    );
    expect(posted("/paste-image")).toHaveLength(2);
    fireEvent.change(text, { target: { value: "look" } });
    fireEvent.click(screen.getByText("Send"));
    await vi.waitFor(() => expect(posted("/send")).toHaveLength(1));
    expect(JSON.parse(String(posted("/send")[0]![1].body)).message).toBe("look /p/shot\\ one.png /p/shot\\ one.png");
  });
});

describe("which view a session opens in", () => {
  const session = { id: "s1" } as SessionResponse;

  it("a touch device opens the Read view without mounting the terminal, and remembers a switch", async () => {
    render(<TerminalView session={session} />);
    expect(screen.getByTestId("reading-pane")).not.toBeNull();
    expect(screen.queryByTestId("live-terminal")).toBeNull();
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    expect(screen.getByTestId("live-terminal")).not.toBeNull();
    expect(window.localStorage.getItem(PHONE_VIEW_KEY)).toBe("terminal");
    fireEvent.click(screen.getByTestId("terminal-show-reading"));
    expect(screen.getByTestId("reading-pane")).not.toBeNull();
    expect(window.localStorage.getItem(PHONE_VIEW_KEY)).toBe("read");
  });

  // Viktor, 6 Dec 2026: "dont know what read view is" and "i still dont know how to past" a picture.
  it("both views name themselves in a Read | Terminal switch, and the picture button says what it does", () => {
    render(<TerminalView session={session} />);
    const pressed = () =>
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent)
        .filter((t) => t === "Read" || t === "Terminal");
    expect(pressed()).toEqual(["Read"]);
    expect(screen.getByTestId("reading-picture").textContent).toContain("Add picture");
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    expect(pressed()).toEqual(["Terminal"]);
  });

  it("a session with no readable transcript opens in the terminal and offers no Read", async () => {
    reading = { available: false, messages: [] };
    render(<TerminalView session={session} />);
    await vi.waitFor(() => expect(screen.getByTestId("live-terminal")).not.toBeNull());
    expect(screen.queryByTestId("terminal-show-reading")).toBeNull();
    expect(window.localStorage.getItem(PHONE_VIEW_KEY)).toBeNull();
  });

  it("a desktop keeps the terminal and never shows Read", () => {
    coarse.value = false;
    render(<TerminalView session={session} />);
    expect(screen.getByTestId("live-terminal")).not.toBeNull();
    expect(screen.queryByTestId("terminal-show-reading")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
