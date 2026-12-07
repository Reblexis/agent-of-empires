// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MIN_COLUMN_WIDTH, usePaneLayout } from "../paneLayout";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("For you is a column of its own beside the others, and columns keep their width and fold (docs/guides/web/dashboard.md)", () => {
  // For you as a tab among the others, as the 6 Dec build stored it
  const stored = {
    right: [{ tabs: ["foryou", "context", "timeline", "inbox", "utility"], active: "foryou" }],
    bottom: [],
    nextTerminalIndex: 1,
    closedPlugins: [],
    collapsed: { right: false, bottom: false },
  };
  localStorage.setItem(
    "aoe-pane-layout-v2",
    JSON.stringify({ version: 2, starterTabsRemoved: true, template: stored, sessions: { a: stored } }),
  );
  const first = renderHook(() => usePaneLayout("a"));
  const columns = () => first.result.current.layout.right.map((g) => g.tabs);
  expect(columns()).toEqual([["foryou"], ["context", "timeline", "inbox", "utility"]]);
  expect(first.result.current.layout.right[1]!.active).toBe("context");
  // a newly opened tab joins the shared column, never For you's
  act(() => first.result.current.openTab("diff", "right"));
  expect(columns()[0]).toEqual(["foryou"]);
  act(() => first.result.current.setGroupWidth(0, 410));
  act(() => first.result.current.setGroupWidth(1, 10));
  act(() => first.result.current.setGroupCollapsed(1, true));
  first.unmount();

  const again = renderHook(() => usePaneLayout("a"));
  const [forYou, rest] = again.result.current.layout.right;
  expect([forYou!.tabs, forYou!.width, forYou!.collapsed]).toEqual([["foryou"], 410, undefined]);
  expect([rest!.width, rest!.collapsed]).toEqual([MIN_COLUMN_WIDTH, true]);
  act(() => again.result.current.setGroupCollapsed(1, false));
  expect(again.result.current.layout.right[1]!.collapsed).toBeUndefined();
  // closing For you is remembered: it does not come back as a column
  act(() => again.result.current.closeTab("foryou"));
  again.unmount();
  const third = renderHook(() => usePaneLayout("a"));
  expect(third.result.current.layout.right.flatMap((g) => g.tabs)).not.toContain("foryou");
});
