// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { modelName } from "../ChatModel";
import { ReadingPane } from "../ReadingPane";

const menu = {
  models: [
    { name: "Opus 5.6", about: "For complex work", current: true },
    { name: "Haiku 5.5", about: "Fastest", current: false },
  ],
  effort: "high",
};
const skill = (directory: string, root: string) => ({
  directory,
  name: directory,
  description: `About ${directory}`,
  provenance: { kind: "external", root },
});
let replies: Record<string, { status?: number; body: object }>;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.sessionStorage.clear();
  replies = {
    "/models": { body: menu },
    "/model": { body: { confirmed: true, model: "Haiku 5.5", effort: "high" } },
    "/send": { body: { sent: true } },
    "/api/skills": {
      body: {
        roots: [
          { id: "c", consumers: ["claude"] },
          { id: "x", consumers: ["codex"] },
        ],
        skills: [skill("recall", "c"), skill("careful", "c"), skill("design", "c"), skill("deploy", "x")],
      },
    },
  };
  fetchSpy = vi.fn(async (url: string) => {
    const reply = Object.entries(replies).find(([suffix]) => url.endsWith(suffix))?.[1] ?? {
      body: {
        available: true,
        messages: [{ role: "user", text: "hello", offset: 1 }],
        info: { model: "claude-opus-5-6", effort: "high" },
      },
    };
    const status = reply.status ?? 200;
    return { ok: status < 400, status, json: async () => reply.body, text: async () => JSON.stringify(reply.body) };
  });
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pane = (tool: string, readOnly = false) =>
  render(
    <ReadingPane
      sessionId="s1"
      active
      tool={tool}
      readOnly={readOnly}
      onShowTerminal={vi.fn()}
      onUnavailable={vi.fn()}
    />,
  );
const posted = (suffix: string) =>
  fetchSpy.mock.calls.filter(([url]) => String(url).endsWith(suffix)).map(([, init]) => JSON.parse(init.body));
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const label = (name: string) => screen.findByRole("button", { name });

it("chooses a model for this session; the label follows the agent's confirmation", async () => {
  pane("claude");
  fireEvent.click(await label("Opus 5.6 · high"));
  const now = await screen.findByRole("radio", { name: /Opus 5\.6/ });
  expect(now.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText(/next answer takes longer and uses more tokens/)).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /Haiku 5\.5/ }));
  expect(screen.getByRole("button", { name: "Opus 5.6 · high" })).toBeTruthy();
  await label("Haiku 5.5 · high");
  expect(posted("/model")).toEqual([{ model: "Haiku 5.5", effort: "high" }]);

  // A menu that may still be open: say so, keep the label.
  replies["/model"] = { status: 409, body: { error: "menu_open" } };
  fireEvent.click(screen.getByRole("radio", { name: "max" }));
  expect((await screen.findByRole("alert")).textContent).toContain("may still be open in Terminal");
  expect(screen.getByRole("button", { name: "Haiku 5.5 · high" })).toBeTruthy();
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("a read-only viewer sees the label without the choice", async () => {
  pane("claude", true);
  expect(await screen.findByText("Opus 5.6 · high")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Opus 5.6 · high" })).toBeNull();
});

it("lists commands and the agent's skills on '/', inserts and never sends", async () => {
  pane("claude");
  await label("Opus 5.6 · high");
  const rows = () => screen.queryAllByRole("option").map((r) => r.firstElementChild!.textContent);
  type("/");
  await vi.waitFor(() => expect(rows()).toEqual(["/compact", "/clear", "/model", "/careful", "/design", "/recall"]));
  type("/c");
  expect(rows()).toEqual(["/compact", "/clear", "/careful", "/recall"]);
  fireEvent.keyDown(box(), { key: "ArrowDown" });
  fireEvent.keyDown(box(), { key: "ArrowDown" });
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(box().value).toBe("/careful ");
  // Later in a message only skills count.
  type("please /c");
  expect(rows()).toEqual(["/careful", "/recall"]);
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(rows()).toEqual([]);
  // `/model` is Chat's own choice; any other command stays in Terminal.
  type("/mod");
  fireEvent.keyDown(box(), { key: "Tab" });
  expect(box().value).toBe("");
  expect(await screen.findByRole("dialog")).toBeTruthy();
  type("/config ");
  expect(screen.getByRole("button", { name: "Run commands in Terminal" })).toBeTruthy();
  expect(screen.getByTestId<HTMLButtonElement>("reading-send").disabled).toBe(true);
  expect(posted("/send")).toEqual([]);

  type("/design the page");
  fireEvent.click(screen.getByTestId("reading-send"));
  await vi.waitFor(() => expect(posted("/send").map((b) => b.message)).toEqual(["/design the page"]));
});

it("writes a Codex skill its own way, from the add menu too", async () => {
  pane("codex");
  await screen.findByTestId("reading-user");
  fireEvent.click(screen.getByRole("button", { name: "Add picture, file or quote" }));
  fireEvent.click(screen.getByRole("button", { name: "Skills and commands" }));
  const skills = await screen.findByRole("group", { name: "Skills" });
  fireEvent.click(within(skills).getByRole("option", { name: /deploy/ }));
  expect(box().value).toBe("$deploy ");
});

it("names models as the agents' menus do", () => {
  const cases = [
    ["claude-opus-5-6", "Opus 5.6"],
    ["claude-haiku-5-5-20261001", "Haiku 5.5"],
    ["claude-fable-6", "Fable 6"],
    ["gpt-6.2-sol", "GPT-6.2-Sol"],
    ["demo", "demo"],
  ];
  for (const [id, name] of cases) expect(modelName(id!), id).toBe(name);
});
