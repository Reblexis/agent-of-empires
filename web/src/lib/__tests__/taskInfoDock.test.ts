// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { dockTabs, usePaneLayout } from "../paneLayout";
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("merges old task tabs at the active location once and keeps widths and terminals", () => {
  const legacy = {
    right: [
      { tabs: ["context", "timeline", "terminal:7"], active: "timeline", width: 421 },
      { tabs: ["inbox"], active: "inbox" },
    ],
    bottom: [{ tabs: ["utility"], active: "utility" }],
    nextTerminalIndex: 8,
    closedPlugins: ["inbox", "context", "foryou", "plugin:old"],
  };
  const key = "aoe-pane-layout-v2";
  localStorage.setItem(
    key,
    JSON.stringify({
      version: 2,
      starterTabsRemoved: true,
      template: legacy,
      sessions: { a: legacy },
      preferredTab: "utility",
    }),
  );
  const duplicate = {
    ...legacy,
    forYouColumn: true,
    right: [
      { tabs: ["foryou"], active: "foryou", width: 380 },
      { tabs: ["context"], active: "context" },
      { tabs: ["inbox", "timeline"], active: "inbox" },
    ],
  };
  const data = JSON.parse(localStorage.getItem(key)!);
  data.sessions.b = duplicate;
  localStorage.setItem(key, JSON.stringify(data));
  const first = renderHook(() => usePaneLayout("a"));
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.preferredTab).toBe("taskinfo");
  expect(saved.sessions.b.right).toEqual([
    { tabs: ["foryou"], active: "foryou", width: 380 },
    { tabs: ["timeline"], active: "timeline" },
  ]);
  for (const l of [saved.template, saved.sessions.a]) {
    expect(l.right[0]).toEqual({ tabs: ["timeline", "terminal:7"], active: "timeline", width: 421 });
    expect(l.bottom).toEqual([{ tabs: ["taskinfo"], active: "taskinfo" }]);
    expect(l.closedPlugins).toEqual(["plugin:old"]);
    expect(l.nextTerminalIndex).toBe(8);
    expect(dockTabs(l, "right")).toContain("foryou");
  }
  act(() => first.result.current.closeTab("taskinfo"));
  first.unmount();
  expect(dockTabs(renderHook(() => usePaneLayout("a")).result.current.layout, "right")).not.toContain("taskinfo");
});
