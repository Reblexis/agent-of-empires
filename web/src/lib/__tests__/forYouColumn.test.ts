// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MIN_COLUMN_WIDTH, usePaneLayout } from "../paneLayout";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("For you shares tabs by default and custom columns keep their width and fold (docs/guides/web/dashboard.md)", () => {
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
  expect(columns()).toEqual([["foryou", "taskinfo", "timeline", "input"]]);
  act(() => first.result.current.placeTab("foryou", { dock: "right", group: 0, newGroup: true }));
  expect(first.result.current.layout.right[1]!.active).toBe("taskinfo");

  act(() => first.result.current.openTab("diff", "right"));
  expect(columns()[0]).toEqual(["foryou", "diff"]);
  act(() => first.result.current.setGroupWidth(0, 410));
  act(() => first.result.current.setGroupWidth(1, 10));
  act(() => first.result.current.setGroupCollapsed(1, true));
  first.unmount();

  const again = renderHook(() => usePaneLayout("a"));
  const [forYou, rest] = again.result.current.layout.right;
  expect([forYou!.tabs, forYou!.width, forYou!.collapsed]).toEqual([["foryou", "diff"], 410, undefined]);
  expect([rest!.width, rest!.collapsed]).toEqual([MIN_COLUMN_WIDTH, true]);
  act(() => again.result.current.setGroupCollapsed(1, false));
  expect(again.result.current.layout.right[1]!.collapsed).toBeUndefined();
  // closing For you is remembered: it does not come back as a column
  act(() => again.result.current.closeTab("foryou"));
  again.unmount();
  const third = renderHook(() => usePaneLayout("a"));
  expect(third.result.current.layout.right.flatMap((g) => g.tabs)).not.toContain("foryou");
});

// Viktor, 7 Dec 2026: "it should be more like possible in aoe to just move these next ot each other now there are
// issue.s.. and i dont see how to open the for you panel anymore..".
it("a panel he moves next to For you stays there, and reopening For you restores it to the shared strip", () => {
  const first = renderHook(() => usePaneLayout("b"));
  const columns = (h: typeof first) => h.result.current.layout.right.map((g) => g.tabs);
  expect(columns(first)[0]).toEqual(["foryou", "taskinfo", "timeline", "input"]);
  // he drags Timeline into For you's column, and Diff out to a column of its own
  act(() => first.result.current.placeTab("timeline", { dock: "right", group: 0, index: 1 }));
  act(() => first.result.current.openTab("diff", "right"));
  act(() => first.result.current.placeTab("diff", { dock: "right", group: 1, newGroup: true }));
  const moved = columns(first);
  expect(moved[0]).toEqual(["foryou", "timeline", "taskinfo", "input"]);
  expect(moved[1]).toEqual(["diff"]);
  first.unmount();
  // a reload keeps his columns; For you is not pulled out again
  const again = renderHook(() => usePaneLayout("b"));
  expect(columns(again)).toEqual(moved);
  // closed, then opened from the top bar: first in the strip
  act(() => again.result.current.closeTab("foryou"));
  expect(columns(again).flat()).not.toContain("foryou");
  act(() => again.result.current.toggleKind("foryou", "right"));
  expect(columns(again)).toEqual(moved);
});
