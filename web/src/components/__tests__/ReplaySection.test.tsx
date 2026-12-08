// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReplaySection } from "../ReplaySection";
import * as api from "../../lib/api";
import type { ReplayDay } from "../../lib/replay";
vi.mock("../../lib/api", () => ({ getActivityReplay: vi.fn() }));
const get = vi.mocked(api.getActivityReplay);
const from = Date.parse("2026-12-05T08:00:00Z");
const m = 60_000;
const at = (h: number, min: number) => from + (h * 60 + min) * m;
const day: ReplayDay = {
  from,
  first: from,
  sessions: {
    a: { title: "Daily goals", task: null },
    b: { title: "#2053 100 activated Feedglade creators", task: 2053 },
  },
  events: [
    { at: at(10, 10), kind: "open", session: "a" },
    { at: at(10, 11), kind: "sent", session: "a", text: "should we post now?" },
    { at: at(10, 12), kind: "reply", session: "a", text: "Not today." },
    { at: at(10, 13), kind: "reply", session: "b", text: "Recap sent." },
    { at: at(11, 0), kind: "sent", session: "b", text: "how many sign-ups?" },
  ],
  touched: [
    { session: "a", start: at(10, 10), end: at(10, 14) },
    { session: "b", start: at(11, 0), end: at(11, 1) },
  ],
  front: [
    { session: "a", start: at(10, 10), end: at(10, 40) },
    { session: "b", start: at(11, 0), end: at(11, 30) },
  ],
  totals: [
    { session: "a", task: null, seconds: 240 },
    { session: "b", task: 2053, seconds: 60 },
  ],
  unknown: [],
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
  get.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("replays the day: what he sent in full, the time per session and per task, the other sessions folded", async () => {
  get.mockResolvedValue(day);
  render(<ReplaySection timeZone="America/Los_Angeles" taskTitles={new Map([[2053, "Get 100 activated creators"]])} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(get).toHaveBeenCalledWith(from, from + 86_400_000, expect.anything());
  expect(screen.getByText("Sat 5 Dec")).toBeTruthy();
  expect(screen.getByText("should we post now?")).toBeTruthy();
  expect(screen.getByText("Not today.")).toBeTruthy();
  expect(screen.queryByText("Recap sent.")).toBeNull();
  fireEvent.click(screen.getByText("1 reply in 1 other session"));
  expect(screen.getByText("Recap sent.")).toBeTruthy();
  expect(screen.getAllByText("4m").length).toBeGreaterThan(0);
  expect(screen.getByText("no input to 10:10")).toBeTruthy();
  expect(screen.getByTestId("replay-clock").textContent).toBe("11:30");
  fireEvent.click(screen.getByText("tasks"));
  expect(screen.getByText("Get 100 activated creators")).toBeTruthy();
  expect(screen.getByText("No task")).toBeTruthy();
  expect((screen.getByLabelText("Next day") as HTMLButtonElement).disabled).toBe(true);
});

it("a first replay after a daemon start shows Loading while the daemon warms, then the day", async () => {
  get.mockResolvedValueOnce({ warming: true }).mockResolvedValue(day);
  render(<ReplaySection timeZone="America/Los_Angeles" taskTitles={new Map()} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByRole("status").textContent).toBe("Loading...");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.getByText("should we post now?")).toBeTruthy();
});
