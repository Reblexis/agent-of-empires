import { Fragment, type ReactNode } from "react";
import { ChevronRight, Columns2, PanelBottom, PanelRight, Plus, X, type LucideIcon } from "lucide-react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { PaneIcon } from "./PaneIcon";
import type { DockLocation } from "../lib/panes";
import { usePaneDnd, type PaneTabData, type SplitDropData } from "./paneDnd";

export interface PaneDisplay {
  title: string;
  icon: LucideIcon;
  /** A plugin's manifest `icon_asset`, resolved to a fetchable URL. See
   *  `PaneIcon` for the precedence over `icon`. */
  iconAssetUrl?: string;
}

interface Props {
  location: DockLocation;
  /** Persisted index of this group within its dock; carried on the drop
   *  payloads so a drop addresses the right group. */
  groupIndex: number;
  /** Visible tab ids in strip order (the parent pre-filters availability). */
  tabs: string[];
  /** Active tab id; falls back to the first tab if stale/missing. */
  active: string | null;
  /** Title + icon for a tab id (built-in from the registry, or a plugin pane). */
  descriptorFor: (id: string) => PaneDisplay;
  renderBody: (id: string) => ReactNode;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, dock: DockLocation) => void;
  /** Fold this right-dock column to a strip; absent where columns do not fold. */
  onCollapse?: () => void;
  /** Move a tab into a new column beside this one; absent where a group cannot split. */
  onSplit?: (id: string) => void;
  /** Omitted on read-only servers, where the terminal ensure route is
   *  rejected, so the new-terminal control is hidden rather than dead-ended. */
  onNewTerminal?: () => void;
}

const btn =
  "w-5 h-5 flex items-center justify-center shrink-0 rounded text-text-dim hover:text-text-secondary hover:bg-surface-700/50 cursor-pointer transition-colors";

/** A vertical bar marking where a dragged tab would land. */
function InsertionMarker() {
  return <div data-testid="pane-insertion-marker" className="w-0.5 self-stretch bg-brand-500 shrink-0" />;
}

interface SortableTabProps {
  id: string;
  location: DockLocation;
  groupIndex: number;
  isActive: boolean;
  desc: PaneDisplay;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
}

/** One draggable tab. */
function SortableTab({ id, location, groupIndex, isActive, desc, onActivate, onClose }: SortableTabProps) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id,
    data: { type: "pane-tab", dock: location, group: groupIndex } satisfies PaneTabData,
  });
  const name = desc.title.toLowerCase();
  const style = { transform: CSS.Transform.toString(transform), transition };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group relative flex items-center ${isActive ? "shrink-0" : "min-w-9 shrink"} rounded-md transition-colors ${
        isDragging ? "opacity-40" : ""
      } ${
        isActive ? "bg-surface-800 text-text-secondary" : "text-text-dim hover:text-text-secondary hover:bg-surface-800"
      }`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={isActive}
        title={desc.title}
        data-testid={`pane-tab-${id}`}
        onClick={() => onActivate(id)}
        {...listeners}
        className="flex items-center cursor-pointer min-w-0 touch-none overflow-hidden px-1.5"
      >
        <PaneIcon
          icon={desc.icon}
          iconAssetUrl={desc.iconAssetUrl}
          className="hidden @min-[370px]:block mr-1 size-3.5 shrink-0"
        />
        {/* Cut, not ellipsized: a narrow tab keeps as many letters as fit. */}
        <span className="text-xs font-medium whitespace-nowrap overflow-hidden max-w-[10rem]">{desc.title}</span>
      </button>
      {/* The close lies over the tab's end while the pointer is on the tab: it takes no room, so showing it never
          moves the row, and it is slim so a narrow tab still activates and drags from most of its width. */}
      <button
        type="button"
        onClick={() => onClose(id)}
        className="absolute right-0 top-1/2 -translate-y-1/2 w-3.5 h-5 flex items-center justify-center rounded bg-surface-800 text-text-dim hover:text-text-primary cursor-pointer opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        title={`Close ${name}`}
        aria-label={`Close ${name}`}
      >
        <X className="size-3" aria-hidden />
      </button>
    </div>
  );
}

/** A half of a group body that, while a tab is dragged, lifts the drop into a fresh group before or after this
 *  one. */
function SplitDropZone({
  location,
  groupIndex,
  side,
}: {
  location: DockLocation;
  groupIndex: number;
  side: "before" | "after";
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `pane-split:${location}:${groupIndex}:${side}`,
    data: { type: "pane-split", dock: location, group: groupIndex, side } satisfies SplitDropData,
  });
  // Both docks split into side-by-side groups: the left half drops before, the right half after.
  const half = side === "before" ? "top-0 left-0 h-full w-1/2" : "top-0 right-0 h-full w-1/2";
  // Both halves show while a tab is dragged, so where a new column opens is in plain sight.
  return (
    <div
      ref={setNodeRef}
      data-testid={`pane-split-${location}-${groupIndex}-${side}`}
      className={`absolute z-20 flex items-center justify-center border border-dashed text-[11px] font-medium ${half} ${
        isOver
          ? "border-brand-500 bg-brand-600/30 text-text-primary"
          : "border-surface-600 bg-surface-900/70 text-text-secondary"
      }`}
    >
      {side === "before" ? "New column left" : "New column right"}
    </div>
  );
}

/** Renders one dock group: a tab strip plus the active tab's body. */
export function Dock({
  location,
  groupIndex,
  tabs,
  active,
  descriptorFor,
  renderBody,
  onActivate,
  onClose,
  onMove,
  onNewTerminal,
  onCollapse,
  onSplit,
}: Props) {
  const { activeTab, source, dropTarget } = usePaneDnd();
  const { setNodeRef: setGroupRef } = useDroppable({
    id: `pane-group:${location}:${groupIndex}`,
    data: { type: "pane-group", dock: location, group: groupIndex },
  });
  if (tabs.length === 0) return null;
  const activeId = active && tabs.includes(active) ? active : tabs[0]!;
  const target: DockLocation = location === "right" ? "bottom" : "right";
  const MoveIcon = location === "right" ? PanelBottom : PanelRight;
  const activeName = descriptorFor(activeId).title.toLowerCase();
  // Highlight + mark only a drop into a *different* group; a within-group reorder reads from the tabs sliding
  // apart, so a marker there would double up with the gap.
  const isSourceGroup = source?.dock === location && source.group === groupIndex;
  const isDropTarget =
    !!dropTarget &&
    !dropTarget.newGroup &&
    dropTarget.dock === location &&
    dropTarget.group === groupIndex &&
    !isSourceGroup;
  const markerIndex = isDropTarget ? (dropTarget!.index ?? tabs.length) : null;

  return (
    <section
      className={`flex flex-col min-h-0 min-w-0 flex-1 overflow-hidden ${
        isDropTarget ? "ring-2 ring-inset ring-brand-500/70" : ""
      }`}
      data-pane-dock={location}
      data-pane-group={groupIndex}
    >
      <div
        ref={setGroupRef}
        role="tablist"
        className="@container flex items-stretch h-[42px] py-1.5 pl-1 shrink-0 bg-surface-850 border-b border-surface-700/50"
      >
        {/* Tabs narrow and cut their names before any leaves the strip. */}
        <div className="flex items-stretch min-w-0 overflow-hidden">
          <SortableContext items={tabs} strategy={horizontalListSortingStrategy}>
            {tabs.map((id, i) => (
              <Fragment key={id}>
                {markerIndex === i && <InsertionMarker />}
                <SortableTab
                  id={id}
                  location={location}
                  groupIndex={groupIndex}
                  isActive={id === activeId}
                  desc={descriptorFor(id)}
                  onActivate={onActivate}
                  onClose={onClose}
                />
              </Fragment>
            ))}
            {markerIndex === tabs.length && <InsertionMarker />}
          </SortableContext>
        </div>
        <div className="flex items-center ml-auto px-1 gap-0.5 shrink-0">
          <button
            onClick={() => onMove(activeId, target)}
            className={btn}
            title={`Move ${activeName} to ${target} dock`}
            aria-label={`Move ${activeName} to ${target} dock`}
          >
            <MoveIcon className="size-3.5" aria-hidden />
          </button>
          {onSplit && tabs.length > 1 && (
            <button
              onClick={() => onSplit(activeId)}
              className={btn}
              title={`Open ${activeName} in its own column`}
              aria-label={`Open ${activeName} in its own column`}
            >
              <Columns2 className="size-3.5" aria-hidden />
            </button>
          )}
          {onCollapse && (
            <button
              onClick={onCollapse}
              className={btn}
              title={`Collapse ${activeName}`}
              aria-label={`Collapse ${activeName}`}
            >
              <ChevronRight className="size-3.5" aria-hidden />
            </button>
          )}
          {onNewTerminal && (
            <button onClick={onNewTerminal} className={btn} title="New terminal" aria-label="New terminal">
              <Plus className="size-3.5" aria-hidden />
            </button>
          )}
        </div>
      </div>
      <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
        {renderBody(activeId)}
        {activeTab && (
          <>
            <SplitDropZone location={location} groupIndex={groupIndex} side="before" />
            <SplitDropZone location={location} groupIndex={groupIndex} side="after" />
          </>
        )}
      </div>
    </section>
  );
}
