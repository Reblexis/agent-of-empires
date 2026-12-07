// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { afterEach, expect, it, vi } from "vitest";
import { Inbox } from "lucide-react";
import { DockGroups } from "../DockGroups";
import { columnsWidth, DEFAULT_COLUMN_WIDTH, COLLAPSED_COLUMN_WIDTH } from "../../lib/dockColumns";
import { MIN_COLUMN_WIDTH } from "../../lib/paneLayout";

afterEach(cleanup);

it("lays the right dock's groups out as columns that resize and fold", () => {
  const onResize = vi.fn();
  const onCollapse = vi.fn();
  const groups = [
    { group: 0, tabs: ["foryou"], active: "foryou", width: 300 },
    { group: 1, tabs: ["timeline", "inbox"], active: "timeline" },
    { group: 2, tabs: ["context"], active: "context", collapsed: true },
  ];
  render(
    <DndContext>
      <DockGroups
        location="right"
        groups={groups}
        descriptorFor={(id) => ({ title: id === "foryou" ? "For you" : id, icon: Inbox })}
        renderBody={(id) => <div>body of {id}</div>}
        onActivate={() => {}}
        onClose={() => {}}
        onMove={() => {}}
        onResize={onResize}
        onCollapse={onCollapse}
      />
    </DndContext>,
  );
  const [forYou, shared] = screen.getAllByTestId("dock-column");
  // the first column keeps its width, the last open one takes the rest
  expect(forYou!.style.width).toBe("300px");
  expect(shared!.style.width).toBe("");
  fireEvent.click(screen.getByLabelText("Collapse timeline"));
  expect(onCollapse).toHaveBeenCalledWith(1, true);
  fireEvent.click(screen.getByTestId("dock-column-strip"));
  expect(onCollapse).toHaveBeenCalledWith(2, false);

  forYou!.getBoundingClientRect = () => ({ width: 300 }) as DOMRect;
  fireEvent.mouseDown(screen.getByTestId("dock-column-divider"), { clientX: 600 });
  fireEvent.mouseMove(document, { clientX: 680 });
  fireEvent.mouseUp(document);
  expect(onResize).toHaveBeenCalledWith(0, 380);

  // the room the columns need side by side: fixed widths, the last open one's minimum, strips and bars
  const cases: [typeof groups, number][] = [
    [groups, 300 + 5 + MIN_COLUMN_WIDTH + 5 + COLLAPSED_COLUMN_WIDTH],
    [
      [
        { group: 0, tabs: ["foryou"], active: "foryou" },
        { group: 1, tabs: ["inbox"], active: "inbox" },
      ],
      DEFAULT_COLUMN_WIDTH + 5 + MIN_COLUMN_WIDTH,
    ],
    [[{ group: 0, tabs: ["inbox"], active: "inbox" }], MIN_COLUMN_WIDTH],
  ];
  for (const [g, width] of cases) expect(columnsWidth(g)).toBe(width);
});
