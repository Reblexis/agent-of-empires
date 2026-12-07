// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const replay = vi.fn(() => Promise.resolve({ totals: [{ session: "s1", task: 1, seconds: 60 }] }));
vi.mock("../lib/api", () => ({
  getActivityTotals: (...a: unknown[]) => replay(...(a as [])),
  getPlannerTimeline: vi.fn(),
}));

import { useOwnSeconds } from "./useTaskGroups";

afterEach(() => {
  vi.useRealTimers();
  replay.mockClear();
});

describe("Viktor 6 Dec live: aoe suddenly loads for too long", () => {
  it("the replay is not read while the page loads, only once it has settled", () => {
    vi.useFakeTimers();
    renderHook(() => useOwnSeconds("America/Los_Angeles", "2026-12-06"));
    expect(replay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(29_000);
    expect(replay).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(replay).toHaveBeenCalledTimes(1);
  });
});
