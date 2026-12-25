// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ReadingPane } from "../ReadingPane";
import { PHONE_VIEW_KEY } from "../../lib/session";
import { TerminalView } from "../TerminalView";
import type { SessionResponse } from "../../lib/types";

vi.mock("../LiveTerminalView", () => ({ LiveTerminalView: () => <div data-testid="live-terminal" /> }));
const coarse = vi.hoisted(() => ({ value: true }));
vi.mock("../../hooks/useIsCoarsePointer", () => ({ useIsCoarsePointer: () => coarse.value }));

const REPLY = "Fixed the bug.\n\n- one\n- two\n\n> **▶ NEEDS YOU**\n> Merge it?";
let reading: { available: boolean; fresh?: boolean; messages: { role: string; text: string }[]; more?: boolean };
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  coarse.value = true;
  window.localStorage.clear();
  window.sessionStorage.clear();
  reading = {
    available: true,
    messages: [
      { role: "user", text: "fix the bug" },
      { role: "assistant", text: REPLY },
    ],
  };
  fetchSpy = vi.fn(async (url: string) => {
    const body = /\/reading(\?|$)/.test(url)
      ? structuredClone(reading)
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

describe("the session Chat", () => {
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
    fireEvent.click(screen.getByTestId("reading-send"));
    await vi.waitFor(() => expect(posted("/send")).toHaveLength(1));
    expect(JSON.parse(String(posted("/send")[0]![1].body)).message).toBe("look /p/shot\\ one.png /p/shot\\ one.png");
  });
});

describe("which view a session opens in", () => {
  const session = { id: "s1", tool: "codex", status: "Idle" } as SessionResponse;

  it("a touch device opens the Chat without mounting the terminal, and remembers a switch", async () => {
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
  it("both views name themselves in a Chat | Terminal switch, and the picture button says what it does", () => {
    render(<TerminalView session={session} />);
    const pressed = () =>
      screen
        .getAllByRole("button", { pressed: true })
        .map((b) => b.textContent)
        .filter((t) => t === "Chat" || t === "Terminal");
    expect(pressed()).toEqual(["Chat"]);
    expect(screen.getByTestId("reading-picture").getAttribute("aria-label")).toContain("Add picture");
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    expect(pressed()).toEqual(["Terminal"]);
  });

  it("a session with no readable transcript opens in the terminal and can retry Chat", async () => {
    reading = { available: false, messages: [] };
    render(<TerminalView session={session} />);
    await vi.waitFor(() => expect(screen.getByTestId("live-terminal")).not.toBeNull());
    expect(screen.getByTestId("terminal-show-reading")).toBeTruthy();
    expect(window.localStorage.getItem(PHONE_VIEW_KEY)).toBeNull();
  });

  it("whatever the first answer is, the terminal appears; a later failure keeps the conversation", async () => {
    const reply = (ok: boolean, body: unknown) => async () => ({ ok, json: async () => body });
    const answers: [string, () => Promise<unknown>][] = [
      ["not found", reply(false, {})],
      ["no connection", () => Promise.reject(new TypeError("offline"))],
      ["empty", reply(true, {})],
      ["no messages field", reply(true, { available: true })],
      ["unchanged", reply(true, { available: true, unchanged: true, revision: "r" })],
      ["never", () => new Promise(() => {})],
    ];
    vi.useFakeTimers();
    try {
      for (const [name, answer] of answers) {
        fetchSpy.mockImplementation(answer);
        render(<TerminalView session={session} />);
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(screen.queryByTestId("live-terminal"), name).not.toBeNull();
        cleanup();
      }
      fetchSpy.mockImplementation(reply(true, reading));
      render(<TerminalView session={session} />);
      await act(() => vi.advanceTimersByTimeAsync(100));
      fetchSpy.mockImplementation(reply(false, {}));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(screen.getByTestId("reading-user").textContent).toBe("fix the bug");
      expect(screen.queryByTestId("live-terminal")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("desktop Chat keeps the draft through Terminal and suppresses replies during approvals and read-only access", async () => {
    coarse.value = false;
    const view = render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "continue" } });
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    expect(screen.getByTestId("live-terminal")).toBeTruthy();
    fireEvent.click(screen.getByTestId("terminal-show-reading"));
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("continue");
    for (const props of [{ session: { ...session, status: "Waiting" as const } }, { session, readOnly: true }]) {
      view.rerender(<TerminalView {...props} />);
      expect(screen.getByTestId("reading-send")).toHaveProperty("disabled", true);
      fireEvent.keyDown(field, { key: "Enter" });
    }
    expect(posted("/send")).toHaveLength(0);
  });

  it("workspace header opens Chat from the bottom bar and restores a draft after history recall and remount", async () => {
    const props = { session: { ...session, title: "Deploy sidebar" }, workspaceForYou: true, onShowForYou: vi.fn() };
    const view = render(<TerminalView {...props} />);
    await screen.findByTestId("reading-user");
    expect(screen.getByText("Deploy sidebar")).toBeTruthy();
    expect(screen.queryByTestId("show-for-you")).toBeNull();
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "continue" } });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(field.value).toBe("fix the bug");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field.value).toBe("continue");
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    fireEvent(window, new CustomEvent("aoe:show-chat"));
    expect(screen.queryByTestId("live-terminal")).toBeNull();
    view.unmount();
    render(<TerminalView {...props} />);
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("continue");
  });

  it("inserts a workspace file without submitting the prompt", async () => {
    pane();
    await screen.findByTestId("reading-user");
    fetchSpy.mockResolvedValueOnce({ ok: true, json: async () => ({ files: ["web/AGENTS.md", "README.md"] }) });
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "Read @agent" } });
    fireEvent.click(await screen.findByText("web/AGENTS.md"));
    expect(field.value).toBe("Read @web/AGENTS.md ");
    expect(posted("/send")).toHaveLength(0);
  });

  it("Idle cannot hide Stop or enable Send next during a recorded Codex turn", async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...reading, info: { turn_seen: true, turn_id: "turn-1" } }),
    });
    render(<TerminalView session={{ ...session, status: "Idle" }} />);
    const button = await screen.findByRole("button", { name: "Stop" });
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "continue" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    expect(screen.queryByText("Send next")).toBeNull();
    fireEvent.change(field, { target: { value: "continue" } });
    fireEvent.click(button);
    await screen.findByRole("alert");
    expect(JSON.parse(posted("/interrupt-turn")[0]![1].body)).toEqual({ sent: "" });
    expect(posted("/stop")).toHaveLength(0);
    expect(posted("/send")).toHaveLength(0);
    expect(field.value).toBe("continue");
  });

  it("copies a reply as written and a code block as its code alone", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const text = "**Run** this:\n\n```sh\nls -la\npwd\n```";
    reading = { available: true, messages: [{ role: "assistant", text }] };
    pane();
    fireEvent.click(await screen.findByRole("button", { name: "Copy code" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    await screen.findAllByText("Copied");
    expect(writeText.mock.calls.map(([copied]) => copied)).toEqual(["ls -la\npwd", text]);
  });

  // Both seen on real sessions on 25 Dec 2026: the status said running for minutes after a Stop.
  it("after a confirmed Stop, Chat stops saying Working before the status does, and takes back the message", async () => {
    const replies: Record<string, unknown> = {
      "/interrupt-turn": { confirmed: true, returned: "tell a story" },
      "/send": { sent: true },
    };
    const at = [
      { role: "user", text: "a", offset: 1 },
      { role: "assistant", text: "b", offset: 2 },
    ];
    let info: object = {};
    fetchSpy.mockImplementation(async (url: string) => {
      const action = Object.keys(replies).find((suffix) => url.endsWith(suffix));
      const body = action ? replies[action] : { available: true, messages: at, info };
      return { ok: true, status: 200, json: async () => body, text: async () => "{}" };
    });
    const running = { ...session, tool: "claude", status: "Running" as const };
    const view = render(<TerminalView session={running} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "tell a story" } });
    fireEvent.click(screen.getByTestId("reading-send"));
    await vi.waitFor(() => expect(field.value).toBe(""));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await screen.findByText(/^Stopped\./);
    expect(JSON.parse(posted("/interrupt-turn")[0]![1].body)).toEqual({ sent: "tell a story" });
    expect(field.value).toBe("tell a story");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    // The next message starts a turn that can be stopped again.
    fireEvent.click(screen.getByTestId("reading-send"));
    await screen.findByRole("button", { name: "Stop" });
    view.unmount();

    // Codex's own record is enough, also after a reload.
    for (const [turn, stop] of [
      [{ turn_seen: true, turn_id: null }, false],
      [{ turn_seen: true, turn_id: "t" }, true],
      [{ turn_seen: false, turn_id: null }, true],
    ] as const) {
      info = turn;
      render(<TerminalView session={{ ...running, tool: "codex" }} />);
      await screen.findByTestId("reading-assistant");
      expect(!!screen.queryByRole("button", { name: "Stop" }), JSON.stringify(turn)).toBe(stop);
      cleanup();
    }
  });

  it("a text left in the terminal's box blocks sending with a way to Terminal", async () => {
    fetchSpy.mockImplementation(async (url: string) =>
      url.endsWith("/send")
        ? { ok: false, status: 409, json: async () => ({ error: "chat_terminal_busy" }), text: async () => "{}" }
        : { ok: true, status: 200, json: async () => reading, text: async () => "{}" },
    );
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "next" } });
    fireEvent.click(screen.getByTestId("reading-send"));
    fireEvent.click(await screen.findByRole("button", { name: "Open Terminal" }));
    expect(screen.getByTestId("live-terminal")).not.toBeNull();
  });

  it("Stop reaches a working Claude session once and says so when the screen does not confirm it", async () => {
    render(<TerminalView session={{ ...session, tool: "claude", status: "Running" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Stop unconfirmed.");
    expect(posted("/interrupt-turn")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open Terminal" })).toBeTruthy();
  });

  it("a Codex question is answered in its own view, and by a message once its turn is over", async () => {
    const asked = { call_id: "c", index: 0, title: "Which color?", options: ["Red", "Blue"], live: true };
    let questions = [asked, { ...asked, index: 1, title: "Which size?", options: ["Small"] }];
    fetchSpy.mockImplementation(async (url: string) => {
      const body = url.includes("/reading") ? { ...reading, questions } : {};
      const ok = !url.endsWith("/answer-question");
      return { ok, status: ok ? 200 : 409, json: async () => body, text: async () => JSON.stringify(body) };
    });
    const view = pane();
    await screen.findByText("1 of 2 questions");
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "my draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    await screen.findByText(/Answer it in Terminal/);
    expect(JSON.parse(posted("/answer-question")[0]![1].body)).toEqual({ call_id: "c", index: 0, option: 1 });
    expect(posted("/send")).toHaveLength(0);
    view.unmount();

    questions = [{ ...asked, live: false }];
    pane();
    fireEvent.change(await screen.findByLabelText("Another answer"), { target: { value: "Green" } });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    await vi.waitFor(() => expect(posted("/send")).toHaveLength(1));
    expect(JSON.parse(posted("/send")[0]![1].body).message).toBe("Which color?\nGreen");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("my draft");
  });

  it("a new session takes its first message in Chat, and the waiting message survives a reload", async () => {
    reading = { available: false, fresh: true, messages: [] };
    const view = render(<TerminalView session={session} />);
    await screen.findByText(/No messages yet/);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "first words" } });
    fireEvent.click(screen.getByTestId("reading-send"));
    await screen.findByText("Sent");
    view.unmount();
    render(<TerminalView session={session} />);
    expect(screen.getByTestId("reading-user").textContent).toBe("first words");
    reading = { available: true, messages: [{ role: "user", text: "first words" }] };
    await vi.waitFor(() => expect(screen.queryByText("Sent")).toBeNull(), { timeout: 5000 });
    expect(screen.getAllByTestId("reading-user")).toHaveLength(1);
    expect(screen.queryByTestId("live-terminal")).toBeNull();
  });

  it("stages during a question, reorders and edits unsent prompts, then sends one without losing the draft", async () => {
    const view = render(<TerminalView session={{ ...session, status: "Waiting" }} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    for (const text of ["first", "second"]) {
      fireEvent.change(field, { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Queue" }));
    }
    expect(posted("/send")).toHaveLength(0);
    expect(screen.queryByText("Send next")).toBeNull();
    fireEvent.click(screen.getByLabelText("Move prompt 2 up"));
    fireEvent.click(screen.getByLabelText("Edit prompt 1"));
    fireEvent.change(screen.getByLabelText("Prompt 1"), { target: { value: "changed" } });
    fireEvent.click(screen.getByText("Save"));
    fireEvent.change(field, { target: { value: "my draft" } });
    view.unmount();
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    fireEvent.click(screen.getByText("Send next"));
    await vi.waitFor(() => expect(screen.queryByText("Up next · 1")).toBeTruthy());
    expect(posted("/send")).toHaveLength(1);
    expect(JSON.parse(posted("/send")[0]![1].body).message).toBe("changed");
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("my draft");
    fireEvent.click(screen.getByLabelText("Remove prompt 1"));
    expect(screen.queryByText("Send next")).toBeNull();
  });

  it("a rejected queue send stays editable while uncertain delivery waits for history across a reload", async () => {
    const view = render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText("Message");
    fireEvent.change(field, { target: { value: "follow up" } });
    fireEvent.click(screen.getByText("Queue"));
    for (const error of ["chat_terminal_busy", "native_delivery_held"]) {
      fetchSpy.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error }) });
      fireEvent.click(screen.getByText("Send next"));
      await screen.findByRole("alert");
    }
    view.unmount();
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    expect(screen.getByText("Unconfirmed")).toBeTruthy();
    expect(screen.queryByLabelText("Edit prompt 1")).toBeNull();
    reading.messages.push({ role: "user", text: "follow up" });
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    fireEvent.click(screen.getByTestId("terminal-show-reading"));
    await vi.waitFor(() => expect(screen.queryByText("Unconfirmed")).toBeNull());
    expect(posted("/send")).toHaveLength(2);
  });

  it("a touch focus change cannot lose a multiline quote or send it from either action", async () => {
    reading.messages[0]!.text = "first\nsecond";
    pane();
    const message = await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "draft" } });
    const selection = window.getSelection()!;
    selection.selectAllChildren(message);
    fireEvent(document, new Event("selectionchange"));
    const shortcut = screen.getByLabelText("Quote selection");
    fireEvent.pointerDown(shortcut, { pointerType: "touch" });
    selection.removeAllRanges();
    fireEvent(document, new Event("selectionchange"));
    fireEvent.pointerCancel(shortcut);
    expect(screen.queryByLabelText("Quote selection")).toBeNull();
    expect(field.value).toBe("draft");
    for (const menu of [false, true]) {
      selection.selectAllChildren(message);
      fireEvent(document, new Event("selectionchange"));
      const button = menu ? screen.getByTestId("reading-picture") : screen.getByLabelText("Quote selection");
      fireEvent.pointerDown(button, { pointerType: "touch" });
      selection.removeAllRanges();
      fireEvent(document, new Event("selectionchange"));
      fireEvent.pointerUp(button, { pointerType: "touch" });
      fireEvent.click(button);
      if (menu) fireEvent.click(screen.getByText("Quote selection"));
      expect(field.value).toBe("draft\n\n> first\n> second\n\n");
      expect(screen.queryByLabelText("Edit prompt 1")).toBeNull();
      expect(posted("/send")).toHaveLength(0);
      fireEvent.click(screen.getByLabelText("Undo quote"));
      expect(field.value).toBe("draft");
    }
  });

  it("shows new recorded activity and provider measurements without inventing missing usage", async () => {
    const info = {
      model: "demo",
      effort: "high",
      tokens: 25,
      context: 100,
      weekly: 54.5,
      measured_at: "2026-01-01T00:00:00Z",
    };
    fetchSpy.mockResolvedValueOnce({ ok: true, json: async () => ({ ...reading, revision: "v1", info }) });
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...reading,
        revision: "v2",
        info,
        messages: [
          ...reading.messages,
          {
            role: "assistant",
            text: "Changed",
            tools: [
              { name: "Edit", diff: "-old\n+new", status: "completed" },
              { name: "Agent", child: "child1", status: "completed" },
              { name: "Agent", child: "child2" },
              { name: "Bash", about: "git status -sb" },
            ],
          },
        ],
      }),
    });
    render(<TerminalView session={session} />);
    await screen.findByText("Changed");
    expect(fetchSpy.mock.calls[1]![0]).toContain("after=v1");
    fireEvent.click(screen.getByText("4 tool calls"));
    fireEvent.click(screen.getByText("Edit"));
    expect(screen.getByText(/-old/).closest("details")?.open).toBe(true);
    expect(screen.getByText("completed").closest("details")?.open).toBe(true);
    expect(screen.getByText(/child1/).closest("details")?.open).toBe(false);
    expect(screen.getByText(/child1/).textContent).toBe("Child child1 · completed");
    expect(screen.getByText(/child2/).textContent).toBe("Child child2");
    expect(screen.getByText("git status -sb").closest("summary")).toBeNull();
    expect(screen.getByText(/-old/).getAttribute("data-change")).toBe("removed");
    fireEvent.click(screen.getByLabelText(/Last turn used 25% of context/));
    expect(screen.getByText("Last turn · 25 of 100 context tokens (25%)")).toBeTruthy();
    expect(screen.getByText(/54.5%/)).toBeTruthy();
    expect(screen.getByText(/demo/)).toBeTruthy();
  });

  it("Enter confirming keyboard dictation or composition never sends the draft", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    pane();
    const field = await screen.findByLabelText("Message");
    fireEvent.input(field, { target: { value: "partial" }, inputType: "insertCompositionText" });
    fireEvent.input(field, { target: { value: "corrected text" }, inputType: "insertReplacementText" });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(posted("/send")).toHaveLength(0);
    expect(sessionStorage.getItem("aoe.chat.s1")).toBe("corrected text");
    fireEvent.keyDown(field, { key: "Enter" });
    await vi.waitFor(() => expect(posted("/send")).toHaveLength(1));
  });

  it("Codex only suggests skills installed in a compatible root and never sends the selection", async () => {
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        roots: [{ id: "agents-standard", consumers: ["codex"] }],
        skills: [
          { directory: "review", name: "review", provenance: { kind: "external", root: "agents-standard" } },
          {
            directory: "review-private",
            name: "review-private",
            provenance: { kind: "external", root: "claude-user" },
          },
        ],
      }),
    });
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "Run $rev" } });
    fireEvent.click(await screen.findByText("$review"));
    expect(field.value).toBe("Run $review ");
    expect(posted("/send")).toHaveLength(0);
  });

  it("one transcript entry confirms only one of two identical queued replies", async () => {
    const view = pane();
    await screen.findByTestId("reading-user");
    fetchSpy.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url.endsWith("/send") ? { queued: true } : structuredClone(reading)),
    }));
    for (const n of [1, 2]) {
      fireEvent.change(screen.getByLabelText("Message"), { target: { value: "continue" } });
      fireEvent.click(screen.getByTestId("reading-send"));
      await vi.waitFor(() => expect(screen.getAllByText("Queued")).toHaveLength(n));
    }
    reading.messages.push({ role: "user", text: "continue" });
    for (const text of ["received", "working"]) {
      reading.messages.push({ role: "assistant", text });
      for (const active of [false, true]) {
        view.rerender(<ReadingPane sessionId="s1" active={active} onShowTerminal={vi.fn()} onUnavailable={vi.fn()} />);
      }
      await screen.findByText(text);
      expect(screen.queryAllByText("Queued")).toHaveLength(1);
    }
  });

  it("reconciles an uncertain send when history arrived before the receipt", async () => {
    let finish!: () => void;
    const receipt = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fetchSpy.mockImplementation(async (url: string) => {
      if (url.endsWith("/send")) {
        await receipt;
        return { ok: false, status: 409, json: async () => ({ error: "native_delivery_held" }) };
      }
      const revision = String(reading.messages.length);
      const unchanged = url.includes("after=" + revision);
      return {
        ok: true,
        json: async () => (unchanged ? { unchanged, revision } : { ...structuredClone(reading), revision }),
      };
    });
    pane();
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "arrived early" } });
    fireEvent.click(screen.getByTestId("reading-send"));
    reading.messages.push({ role: "user", text: "arrived early" });
    await vi.waitFor(() => expect(screen.getAllByTestId("reading-user")).toHaveLength(2));
    finish();
    await vi.waitFor(() => expect(field.value).toBe(""));
    expect(posted("/send")).toHaveLength(1);
  });

  it("uncertain delivery leaves no duplicate draft when the reply appears in history", async () => {
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    for (const edited of [false, true]) {
      const text = edited ? "send another" : "fix the bug";
      fireEvent.change(field, { target: { value: text } });
      fetchSpy.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: "native_delivery_held" }) });
      fireEvent.click(screen.getByTestId("reading-send"));
      await screen.findByRole("alert");
      expect(field.value).toBe(text);
      if (edited) fireEvent.change(field, { target: { value: "next" } });
      reading.messages = [...reading.messages, { role: "user", text }];
      fireEvent.click(screen.getByTestId("reading-show-terminal"));
      fireEvent.click(screen.getByTestId("terminal-show-reading"));
      await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(field.value).toBe(edited ? "next" : "");
    }
    expect(posted("/send")).toHaveLength(2);
  });

  it("retries one Codex delivery ID, then reconciles the queued reply with history", async () => {
    render(<TerminalView session={session} />);
    await screen.findByTestId("reading-user");
    const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
    fireEvent.change(field, { target: { value: "ok" } });
    fetchSpy.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByTestId("reading-send"));
    await screen.findByRole("alert");
    fetchSpy.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ queued: true }) });
    fireEvent.click(screen.getByTestId("reading-send"));
    await screen.findByText("Queued");
    const ids = posted("/send").map(([, init]) => JSON.parse(init.body).delivery_id);
    expect(ids[0]).toBeTruthy();
    expect(ids).toEqual([ids[0], ids[0]]);
    reading.messages.push({ role: "user", text: "ok" });
    fireEvent.click(screen.getByTestId("reading-show-terminal"));
    fireEvent.click(screen.getByTestId("terminal-show-reading"));
    await vi.waitFor(() => expect(screen.queryByText("Queued")).toBeNull());
    expect(screen.getAllByText("ok")).toHaveLength(1);
  });
});
