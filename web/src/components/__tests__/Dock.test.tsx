// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

import { Dock } from "../Dock";
import { PaneDndStateContext } from "../paneDnd";
import { BUILTIN_PANES } from "../../lib/panes";

const body = (id: string) => <div data-testid={`body-${id}`}>{id}</div>;
const descriptorFor = (id: string) => {
  // Tests only feed built-in tab ids; resolve "terminal:0" to the terminal pane.
  const kind = id.startsWith("terminal") ? "terminal" : id;
  const d = BUILTIN_PANES.find((p) => p.id === kind)!;
  return { title: d.title, icon: d.icon };
};

function renderDock(props: Partial<React.ComponentProps<typeof Dock>> = {}) {
  return render(
    <Dock
      location="right"
      groupIndex={0}
      tabs={["diff", "terminal:0"]}
      active="terminal:0"
      descriptorFor={descriptorFor}
      renderBody={body}
      onActivate={vi.fn()}
      onClose={vi.fn()}
      onMove={vi.fn()}
      onNewTerminal={vi.fn()}
      {...props}
    />,
  );
}

describe("Dock", () => {
  it("renders one tab per id but only the active body", () => {
    const { getByTestId, queryByTestId } = renderDock();
    expect(getByTestId("pane-tab-diff")).toBeTruthy();
    expect(getByTestId("pane-tab-terminal:0")).toBeTruthy();
    // Only the active tab's body is mounted.
    expect(getByTestId("body-terminal:0")).toBeTruthy();
    expect(queryByTestId("body-diff")).toBeNull();
  });

  // Viktor, 7 Dec 2026: "why are they twice there when i hover over one it shows the close next to it and shifts".
  it("shows a pane's icon once: a tab is its name, and hovering a tab never shifts the row", () => {
    const { getByTestId, getByLabelText } = renderDock({
      tabs: ["context", "timeline", "inbox", "utility"],
      active: "context",
    });
    for (const [id, title] of [
      ["context", "Context"],
      ["timeline", "Timeline"],
      ["inbox", "Inbox"],
      ["utility", "Utility"],
    ] as const) {
      const tab = getByTestId(`pane-tab-${id}`);
      expect(tab.textContent, id).toBe(title);
      // the icon is the top bar's
      expect(tab.querySelector("svg, img"), id).toBeNull();
    }
    // an inactive tab's close is always in the row, laid over the tab, so showing it takes no room
    const close = getByLabelText("Close timeline");
    expect(close.className).toContain("absolute");
    expect(close.className).not.toContain("hidden");
  });

  // Viktor, 7 Dec 2026: "i still can't put multiple next to each other horiontally or idk how to ahieve it".
  it("puts the active panel in its own column from a button in the header", () => {
    const onSplit = vi.fn();
    const { getByLabelText, queryByLabelText, rerender } = renderDock({
      tabs: ["context", "timeline"],
      active: "timeline",
      onSplit,
    });
    fireEvent.click(getByLabelText("Open timeline in its own column"));
    expect(onSplit).toHaveBeenCalledWith("timeline");
    // a column of one tab has nothing to split
    rerender(
      <Dock
        location="right"
        groupIndex={0}
        tabs={["timeline"]}
        active="timeline"
        descriptorFor={descriptorFor}
        renderBody={body}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onMove={vi.fn()}
        onSplit={onSplit}
      />,
    );
    expect(queryByLabelText("Open timeline in its own column")).toBeNull();
  });

  it("routes tab clicks, close, move, and new-terminal controls to their callbacks", () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    const onMove = vi.fn();
    const onNewTerminal = vi.fn();
    const { getByTestId, getByLabelText } = renderDock({ onActivate, onClose, onMove, onNewTerminal });
    fireEvent.click(getByTestId("pane-tab-diff"));
    expect(onActivate).toHaveBeenCalledWith("diff");
    fireEvent.click(getByLabelText("Close diff"));
    expect(onClose).toHaveBeenCalledWith("diff");
    fireEvent.click(getByLabelText("Move terminal to bottom dock"));
    expect(onMove).toHaveBeenCalledWith("terminal:0", "bottom");
    fireEvent.click(getByLabelText("New terminal"));
    expect(onNewTerminal).toHaveBeenCalled();
  });

  it("shows split drop zones only while a tab is being dragged", () => {
    // Baseline Dock with no drag in progress: no split zones mounted (assert
    // after mounting so this catches unconditional rendering, not an empty DOM).
    const { unmount } = renderDock();
    expect(document.querySelector('[data-testid="pane-split-right-0-before"]')).toBeNull();
    expect(document.querySelector('[data-testid="pane-split-right-0-after"]')).toBeNull();
    unmount();

    render(
      <PaneDndStateContext.Provider
        value={{ activeTab: "diff", source: { dock: "right", group: 0 }, dropTarget: null }}
      >
        <Dock
          location="right"
          groupIndex={0}
          tabs={["diff", "terminal:0"]}
          active="terminal:0"
          descriptorFor={descriptorFor}
          renderBody={body}
          onActivate={vi.fn()}
          onClose={vi.fn()}
          onMove={vi.fn()}
        />
      </PaneDndStateContext.Provider>,
    );
    expect(document.querySelector('[data-testid="pane-split-right-0-before"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="pane-split-right-0-after"]')).toBeTruthy();
  });
});
