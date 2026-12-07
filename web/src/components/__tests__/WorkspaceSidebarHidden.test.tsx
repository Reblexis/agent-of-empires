// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { WorkspaceSidebar } from "../WorkspaceSidebar";
import { buildSessionGroups } from "../../lib/sidebarGroups";
import type { SessionResponse, Workspace } from "../../lib/types";
import { makeSession, makeWorkspace } from "./fixtures";

type Props = React.ComponentProps<typeof WorkspaceSidebar>;
const noop = () => {};

const workspace = (id: string, sessions: Partial<SessionResponse>[]) =>
  makeWorkspace(
    id,
    sessions.map((s) => makeSession({ title: "t", project_path: "/repo-a", group_path: "", status: "Stopped", ...s })),
    { projectPath: "/repo-a" },
  );

function renderSidebar(workspaces: Workspace[], over: Partial<Props> = {}) {
  const props: Props = {
    workspaces,
    groups: buildSessionGroups(workspaces, {
      idleDecayWindowMs: 60_000,
      sortMode: "lastActivity",
      isCollapsed: () => false,
    }),
    nestedGroups: [],
    orgGroups: [],
    onToggleSubgroup: noop,
    onToggleOrg: noop,
    onToggleOrgRepo: noop,
    onReorderWorkspaces: noop,
    onReorderGroups: noop,
    activeId: null,
    open: true,
    onToggle: noop,
    onSelect: vi.fn(),
    onToggleGroup: noop,
    onUpdateRepoAppearance: noop,
    onNew: noop,
    onCreateSession: noop,
    savedProjects: [],
    onAddProject: noop,
    onEditProject: noop,
    onRemoveProject: noop,
    onSettings: noop,
    onRestoreSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onEmptyTrash: vi.fn(),
    sortMode: "lastActivity",
    onSortModeChange: noop,
    pluginSortRef: null,
    onPluginSortChange: noop,
    axis: "group",
    onAxisChange: noop,
    ...over,
  };
  const rendered = render(<WorkspaceSidebar {...props} />);
  return { ...props, ...rendered };
}
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const query = (id: string) => screen.queryByTestId(id);
const HID = "2026-12-06T23:00:00Z";

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("aoe-web-settings", JSON.stringify({ sidebarActiveOnly: false }));
});
afterEach(cleanup);

// docs/guides/session-focus.md
describe("WorkspaceSidebar hidden sessions", () => {
  const focusWs = workspace("in-focus", [{ id: "f1", title: "Daily goals" }]);
  const hiddenWs = workspace("parked", [{ id: "h1", title: "Diet system v1", hidden_at: HID }]);

  it("counts every live session, shows hidden ones only on demand, and unhides from the section", () => {
    const onHiddenToggle = vi.fn();
    renderSidebar([focusWs], {
      hiddenWorkspaces: [hiddenWs],
      focus: { active: 2, hidden: 1, hiddenNeedsYou: false },
      onHiddenToggle,
    });
    expect(screen.getByTestId("sidebar-focus-count").textContent).toContain("2 active");
    expect(screen.queryByText("Diet system v1")).toBeNull();
    expect(query("sidebar-hidden-needs-you")).toBeNull();

    click("sidebar-hidden-toggle");
    expect(screen.getByTestId("sidebar-hidden-section").textContent).toContain("Diet system v1");
    click("sidebar-unhide");
    expect(onHiddenToggle).toHaveBeenCalledWith(hiddenWs, false);

    click("sidebar-hidden-toggle");
    expect(query("sidebar-hidden-section")).toBeNull();
  });

  it("tapping the hidden count scrolls the list to the Hidden section, and a reload with it open does not", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const rafs: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => (rafs.push(cb), rafs.length));
    const props = { hiddenWorkspaces: [hiddenWs], focus: { active: 2, hidden: 1, hiddenNeedsYou: false } };
    renderSidebar([focusWs], props);
    click("sidebar-hidden-toggle");
    rafs.splice(0).forEach((cb) => cb(0));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(screen.getByTestId("sidebar-hidden-section"));
    cleanup();
    scroll.mockClear();
    renderSidebar([focusWs], props);
    rafs.splice(0).forEach((cb) => cb(0));
    expect(query("sidebar-hidden-section")).not.toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("a hidden session that needs your answer stays hidden and marks the count red", () => {
    renderSidebar([focusWs], {
      hiddenWorkspaces: [hiddenWs],
      focus: { active: 2, hidden: 1, hiddenNeedsYou: true },
    });
    expect(query("sidebar-hidden-needs-you")).not.toBeNull();
    expect(screen.queryByText("Diet system v1")).toBeNull();
  });

  it("with none hidden reads only the active count", () => {
    renderSidebar([focusWs], { hiddenWorkspaces: [], focus: { active: 1, hidden: 0, hiddenNeedsYou: false } });
    expect(screen.getByTestId("sidebar-focus-count").textContent).toBe("1 active");
    expect(query("sidebar-hidden-toggle")).toBeNull();
  });
});
