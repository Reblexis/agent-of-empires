import { Fragment, useRef, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";

import { COLLAPSED_COLUMN_WIDTH, DEFAULT_COLUMN_WIDTH, DIVIDER_WIDTH } from "../lib/dockColumns";
import { MIN_COLUMN_WIDTH } from "../lib/paneLayout";
import type { DockLocation } from "../lib/panes";
import { Dock, type PaneDisplay } from "./Dock";

/** One rendered group: its persisted index, its visible tabs, the active one, and a right-dock column's width and
 *  fold. */
export interface DockGroupView {
  group: number;
  tabs: string[];
  active: string | null;
  width?: number;
  collapsed?: boolean;
}

interface Props {
  location: DockLocation;
  groups: DockGroupView[];
  descriptorFor: (id: string) => PaneDisplay;
  renderBody: (id: string) => ReactNode;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, dock: DockLocation) => void;
  onNewTerminal?: () => void;
  /** Right dock: a column's new width after a drag of the bar on its right. */
  onResize?: (group: number, width: number) => void;
  /** Right dock: fold a column to a strip or open it again. */
  onCollapse?: (group: number, collapsed: boolean) => void;
  /** Right dock: move a tab into a new column after the given one. */
  onSplit?: (id: string, afterGroup: number) => void;
}

/** The bar between two right-dock columns: dragging it sets the width of the column on its left. */
function ColumnDivider({ column, onResize }: { column: () => HTMLElement | null; onResize: (width: number) => void }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize column"
      data-testid="dock-column-divider"
      onMouseDown={(e) => {
        const el = column();
        if (!el) return;
        e.preventDefault();
        const x = e.clientX;
        const start = el.getBoundingClientRect().width;
        let width: number | null = null;
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
        const move = (m: MouseEvent) => {
          width = Math.max(MIN_COLUMN_WIDTH, start + m.clientX - x);
          el.style.width = `${width}px`;
        };
        const up = () => {
          document.removeEventListener("mousemove", move);
          document.removeEventListener("mouseup", up);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          if (width !== null) onResize(width);
        };
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      }}
      style={{ width: DIVIDER_WIDTH }}
      className="shrink-0 cursor-col-resize border-x border-surface-700/40 bg-surface-900 hover:bg-brand-600/50 transition-colors duration-75"
    />
  );
}

/** Lays a dock's groups out side by side. In the right dock each group is a column with its own width (the last
 *  takes what is left), a bar to drag between columns, and a fold to a strip (docs/guides/web/dashboard.md). */
export function DockGroups({
  location,
  groups,
  descriptorFor,
  renderBody,
  onActivate,
  onClose,
  onMove,
  onNewTerminal,
  onResize,
  onCollapse,
  onSplit,
}: Props) {
  const columns = useRef(new Map<number, HTMLDivElement>());
  if (groups.length === 0) return null;
  const isRight = location === "right";
  const open = groups.filter((g) => !g.collapsed);
  const lastOpen = open[open.length - 1];
  return (
    <div className="flex flex-row min-h-0 min-w-0 flex-1 overflow-hidden">
      {groups.map((g, i) => {
        const prev = groups[i - 1];
        const divider =
          i > 0 && isRight && onResize && prev && !prev.collapsed && !g.collapsed ? (
            <ColumnDivider
              column={() => columns.current.get(prev.group) ?? null}
              onResize={(width) => onResize(prev.group, width)}
            />
          ) : i > 0 ? (
            <div className="shrink-0 border-l border-surface-700/40" />
          ) : null;
        if (isRight && g.collapsed) {
          const title = descriptorFor(g.active ?? g.tabs[0]!).title;
          return (
            <Fragment key={g.group}>
              {divider}
              <button
                type="button"
                data-testid="dock-column-strip"
                onClick={() => onCollapse?.(g.group, false)}
                aria-label={`Open ${title}`}
                title={`Open ${title}`}
                style={{ width: COLLAPSED_COLUMN_WIDTH }}
                className="shrink-0 flex flex-col items-center gap-2 py-2 bg-surface-900 text-text-secondary hover:text-text-primary cursor-pointer"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                <span className="text-xs [writing-mode:vertical-rl]">{title}</span>
              </button>
            </Fragment>
          );
        }
        const fixed = isRight && g !== lastOpen;
        return (
          <Fragment key={g.group}>
            {divider}
            <div
              ref={(el) => {
                if (el) columns.current.set(g.group, el);
                else columns.current.delete(g.group);
              }}
              data-testid={isRight ? "dock-column" : undefined}
              style={fixed ? { width: g.width ?? DEFAULT_COLUMN_WIDTH } : undefined}
              className={`flex min-h-0 min-w-0 overflow-hidden ${fixed ? "shrink-0" : "flex-1"}`}
            >
              <Dock
                location={location}
                groupIndex={g.group}
                tabs={g.tabs}
                active={g.active}
                descriptorFor={descriptorFor}
                renderBody={renderBody}
                onActivate={onActivate}
                onClose={onClose}
                onMove={onMove}
                onNewTerminal={onNewTerminal}
                onSplit={isRight && onSplit ? (id) => onSplit(id, g.group) : undefined}
                onCollapse={isRight && onCollapse && groups.length > 1 ? () => onCollapse(g.group, true) : undefined}
              />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
