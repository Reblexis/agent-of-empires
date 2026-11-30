// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDashboardPresence } from "./useDashboardPresence";

describe("useDashboardPresence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports foreground use, then clears presence when the dashboard is hidden", () => {
    let visible = true;
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = renderHook(() => useDashboardPresence());
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/presence",
      expect.objectContaining({ body: '{"active":true,"session":null,"idleS":0}', keepalive: false }),
    );

    visible = false;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/presence",
      expect.objectContaining({ body: '{"active":false,"session":null,"idleS":0}', keepalive: true }),
    );

    unmount();
  });

  it("reports which session is open and how long nothing was touched", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", fetchMock);
    const last = () => JSON.parse(fetchMock.mock.lastCall![1].body);

    const { rerender, unmount } = renderHook(({ id }) => useDashboardPresence(id), {
      initialProps: { id: "8c9235711bc24df2" as string | null },
    });
    expect(last()).toEqual({ active: true, session: "8c9235711bc24df2", idleS: 0 });
    act(() => void vi.advanceTimersByTime(30_000));
    expect(last().idleS).toBe(30);
    act(() => void window.dispatchEvent(new Event("keydown")));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(last().idleS).toBe(10);
    rerender({ id: "57871537aaaaaaaa" });
    expect(last().session).toBe("57871537aaaaaaaa");
    unmount();
    expect(last().active).toBe(false);
    vi.useRealTimers();
  });
});
