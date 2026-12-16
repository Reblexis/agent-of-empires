// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentInputPane } from "../AgentInputPane";
import { previewOf } from "../../lib/agentInput";
import type { AgentInput } from "../../lib/api";
import type { SessionResponse } from "../../lib/types";

const inputs: AgentInput[] = [
  {
    offset: 10,
    timestamp: Date.UTC(2026, 11, 15, 23, 37),
    source: "reminder",
    label: "date",
    text: "<system-reminder>\nToday's date is 2026-12-15.\n</system-reminder>",
  },
  {
    offset: 20,
    timestamp: Date.UTC(2026, 11, 15, 23, 37),
    source: "send",
    sender: "block",
    text: "Your task brief is in brief.md.",
  },
  {
    offset: 30,
    timestamp: Date.UTC(2026, 11, 15, 23, 40),
    source: "person",
    label: "queued",
    text: "also check phone width",
  },
  {
    offset: 40,
    timestamp: Date.UTC(2026, 11, 15, 23, 41),
    source: "hook",
    label: "PreToolUse:Bash",
    text: "blocked: use flock",
  },
];
const getSessionInput = vi.fn(async () => ({ available: true, inputs, more: false, revision: "r1" }));
vi.mock("../../lib/api", () => ({ getSessionInput: () => getSessionInput() }));
const requestOpenSession = vi.fn();
vi.mock("../../lib/sessionRoute", () => ({ requestOpenSession: (id: string) => requestOpenSession(id) }));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const sessions = [{ id: "block", title: "Block (15 Dec): improve AoE" }] as SessionResponse[];

// Viktor, 15 Dec: "id like to see whawt is beinig said to agent in some tab".
it("shows what was said to the agent, in order, with who said it", async () => {
  render(<AgentInputPane sessionId="s1" sessions={sessions} />);
  const rows = await screen.findAllByTestId("agent-input");
  expect(rows.map((r) => r.dataset.source)).toEqual(["reminder", "send", "person", "hook"]);

  // A send names its sender and opens that session.
  const sender = within(rows[1]!).getByText("Block (15 Dec): improve AoE");
  fireEvent.click(sender);
  expect(requestOpenSession).toHaveBeenCalledWith("block");
  expect(within(rows[2]!).getByText("queued")).toBeTruthy();
  expect(within(rows[2]!).getByText("also check phone width")).toBeTruthy();

  // A reminder starts folded to one line and opens to its exact text.
  const fold = within(rows[0]!).getByRole("button");
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  expect(within(rows[0]!).queryByText(/<system-reminder>/)).toBeNull();
  fireEvent.click(fold);
  expect(within(rows[0]!).getByText(/<system-reminder>/).tagName).toBe("PRE");

  // Messages keeps only what people and sessions said, and is remembered.
  fireEvent.click(screen.getByRole("button", { name: /Messages/ }));
  expect(screen.getAllByTestId("agent-input").map((r) => r.dataset.source)).toEqual(["send", "person"]);
  expect(localStorage.getItem("aoe-input-filter")).toBe("messages");
});

it("says so when the session has no transcript", async () => {
  getSessionInput.mockResolvedValueOnce({ available: false, inputs: [], more: false, revision: "" });
  render(<AgentInputPane sessionId="s1" sessions={[]} />);
  expect(await screen.findByText("No transcript for this session")).toBeTruthy();
});

it("previews a folded input by its first meaningful clause", () => {
  const cases: [AgentInput["source"], string, string][] = [
    ["reminder", "<system-reminder>\nToday's date is 2026-12-15.\n</system-reminder>", "Today's date is 2026-12-15."],
    ["harness", "# AGENTS.md instructions for /x\nmore", "AGENTS.md instructions for /x"],
    ["notification", "<task-notification><summary>Build finished</summary></task-notification>", "Build finished"],
  ];
  for (const [source, text, expected] of cases) {
    expect(previewOf({ offset: 0, source, text }), text).toBe(expected);
  }
});
