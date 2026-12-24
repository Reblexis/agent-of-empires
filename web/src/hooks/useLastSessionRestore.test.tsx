// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";

import { LAST_SESSION_KEY, useLastSessionRestore } from "./useLastSessionRestore";

type Params = {
  activeSessionId: string | null;
  sessions: readonly { id: string }[];
  sessionsLoaded: boolean;
  firstId?: string;
  onRestore?: () => void;
};

const params = (over: Partial<Params> = {}): Params => ({
  activeSessionId: null,
  sessions: [{ id: "s1" }],
  sessionsLoaded: true,
  ...over,
});

function setup(initialEntry: string, initialProps: Params = params()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[initialEntry]}>{children}</MemoryRouter>
  );
  return renderHook(
    (props: Params) => {
      const location = useLocation();
      const navigate = useNavigate();
      useLastSessionRestore(props);
      return { location, navigate };
    },
    { wrapper, initialProps },
  );
}

function stubStandalone(standalone: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: query === "(display-mode: standalone)" && standalone, media: query })),
  );
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useLastSessionRestore", () => {
  it("home opens the named session before the last one", async () => {
    localStorage.setItem(LAST_SESSION_KEY, "s1");
    const { result } = setup("/", params({ sessions: [{ id: "s1" }, { id: "assistant" }], firstId: "assistant" }));
    await waitFor(() => expect(result.current.location.pathname).toBe("/session/assistant"));
  });

  // #2907: "when i refresh it goes to daily goals instaed to hte last session". A browser tab and the installed app both resume.
  it.each([true, false])(
    "refresh landing on home goes to the last session, not the home screen (standalone=%s)",
    async (standalone) => {
      stubStandalone(standalone);
      localStorage.setItem(LAST_SESSION_KEY, "s1");
      const onRestore = vi.fn();
      const { result } = setup("/", params({ onRestore }));
      await waitFor(() => expect(result.current.location.pathname).toBe("/session/s1"));
      // App closes the phone's session list on this call, so the reopened session is what shows.
      expect(onRestore).toHaveBeenCalledTimes(1);
    },
  );

  it("drops a stored id that no longer matches a loaded session", async () => {
    stubStandalone(true);
    localStorage.setItem(LAST_SESSION_KEY, "gone");
    const { result } = setup("/");
    await waitFor(() => expect(localStorage.getItem(LAST_SESSION_KEY)).toBeNull());
    expect(result.current.location.pathname).toBe("/");
  });

  it("does nothing on a cold launch with no stored session", async () => {
    const { result } = setup("/");
    await waitFor(() => expect(result.current.location.pathname).toBe("/"));
    expect(localStorage.getItem(LAST_SESSION_KEY)).toBeNull();
  });

  it("waits for the sessions list before restoring", async () => {
    stubStandalone(true);
    localStorage.setItem(LAST_SESSION_KEY, "s1");
    const { result, rerender } = setup("/", params({ sessions: [], sessionsLoaded: false }));
    expect(result.current.location.pathname).toBe("/");
    rerender(params());
    await waitFor(() => expect(result.current.location.pathname).toBe("/session/s1"));
  });

  it("does not override a deep link to a session", async () => {
    localStorage.setItem(LAST_SESSION_KEY, "s1");
    const { result } = setup(
      "/session/other",
      params({ activeSessionId: "other", sessions: [{ id: "s1" }, { id: "other" }] }),
    );
    await waitFor(() => expect(localStorage.getItem(LAST_SESSION_KEY)).toBe("other"));
    expect(result.current.location.pathname).toBe("/session/other");
  });

  it("an in-app return home keeps the last session for the next refresh", async () => {
    const { result, rerender } = setup("/session/s1", params({ activeSessionId: "s1" }));
    await waitFor(() => expect(localStorage.getItem(LAST_SESSION_KEY)).toBe("s1"));

    act(() => result.current.navigate("/"));
    rerender(params());

    expect(result.current.location.pathname).toBe("/");
    expect(localStorage.getItem(LAST_SESSION_KEY)).toBe("s1");
  });
});
