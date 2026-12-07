// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UtilityPane } from "../UtilityPane";
import * as api from "../../lib/api";
import type { SessionResponse } from "../../lib/types";
vi.mock("../../lib/api", () => ({ getTaskUtility: vi.fn(), refreshTaskUtility: vi.fn() }));
const get = vi.mocked(api.getTaskUtility);
const refresh = vi.mocked(api.refreshTaskUtility);

const session = { id: "s1", task: 2330, parent_session_id: null } as unknown as SessionResponse;
const terms = ["Fears[2027-01-01]", "feedglade-3:Activated accounts, last 30 days[2027-01-01]"];
const snapshot = {
  utility: {
    terms: [
      {
        instance: "https://telarchy.fleet.vcihal.com",
        workspace: "ef0b39e6-dedb-4636-942c-cd7ea8de75df",
        metric: "Fears",
        date: "2027-01-01",
        weight: 90,
        inverse: true,
      },
      {
        instance: "https://telarchy.com",
        workspace: "feedglade-3",
        metric: "Activated accounts, last 30 days",
        date: "2027-01-01",
        weight: 10,
      },
    ],
    divisor: 800,
    pricedBy: { number: 638 },
  },
  terms,
  estimate: { at: "2026-12-06T20:00:00Z", session: "s1", terms, stop: [600, 7], finish: [592, 9] },
  asked: { at: "2026-12-06T19:58:00Z", session: "s1", terms },
  next_at: "2026-12-07T08:00:00Z",
  can_refresh: true,
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-06T23:00:00Z"));
  get.mockReset();
  refresh.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

// Viktor, 6 Dec 2026: "last refreshhed time shown there and then also next refresh time ... there should be also
// manual refresh optino ofc.. wchih asks the agent to refresh when clicked".
it("shows the formula, both totals, the last and next refresh, and Refresh asks the main session", async () => {
  get.mockResolvedValue(snapshot);
  refresh.mockResolvedValue(true);
  render(<UtilityPane session={session} sessions={[session]} readOnly={false} />);
  await flush();
  expect(get).toHaveBeenCalledWith(2330, expect.anything());
  for (const text of ["Fears[2027-01-01]", "feedglade-3:Activated accounts, last 30 days[2027-01-01]", "Stop now"]) {
    expect(screen.getByText(text)).toBeTruthy();
  }
  // (90 × 400 + 10 × 7) / 800 and (90 × 408 + 10 × 9) / 800
  expect(screen.getByText("45.09")).toBeTruthy();
  expect(screen.getByText(/Refreshed 3h ago/)).toBeTruthy();
  expect(screen.getByText(/^Next /)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await flush();
  expect(refresh).toHaveBeenCalledWith(2330);
});

it("has no Refresh in read-only mode, w for a weight not set, and says when the task has no utility", async () => {
  const unweighted = {
    ...snapshot,
    utility: {
      ...snapshot.utility,
      terms: [snapshot.utility.terms[0]!, { ...snapshot.utility.terms[1]!, weight: null }],
    },
  };
  get.mockResolvedValue(unweighted);
  render(<UtilityPane session={session} sessions={[session]} readOnly />);
  await flush();
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(screen.getAllByText("w").length).toBeGreaterThan(0);
  cleanup();
  get.mockResolvedValue({ ...snapshot, utility: null });
  render(<UtilityPane session={session} sessions={[session]} readOnly={false} />);
  await flush();
  expect(screen.getByText("#2330 has no utility.")).toBeTruthy();
});
