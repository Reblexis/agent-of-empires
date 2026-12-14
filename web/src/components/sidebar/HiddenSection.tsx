import { Eye } from "lucide-react";
import type { ComponentProps, Ref } from "react";
import type { SidebarWorkspaceView } from "../../lib/sidebarGroups";
import type { Workspace } from "../../lib/types";
import { SessionRow } from "./SessionRow";

export function FocusCount({
  focus,
  expanded,
  onToggle,
}: {
  focus: { active: number; hidden: number; hiddenNeedsYou: boolean };
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="ml-auto flex min-w-0 items-center text-[11px] font-mono text-text-secondary">
      {focus.hidden > 0 && (
        <button
          type="button"
          onClick={onToggle}
          aria-pressed={expanded}
          data-testid="sidebar-hidden-toggle"
          className={`flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 cursor-pointer transition-colors duration-150 ease-out ${
            expanded ? "bg-brand-500/15 text-brand-500" : "hover:text-text-secondary hover:bg-surface-700/40"
          }`}
        >
          {focus.hiddenNeedsYou && (
            <span className="h-1.5 w-1.5 rounded-full bg-status-error" data-testid="sidebar-hidden-needs-you" />
          )}
          {focus.hidden} hidden
        </button>
      )}
    </div>
  );
}

/** Hidden live sessions, dimmed, each with an Unhide icon; opened and drawn like any row. */
export function HiddenSection({
  workspaces,
  rowProps,
  onUnhide,
  sectionRef,
}: {
  workspaces: Workspace[];
  sectionRef?: Ref<HTMLElement>;
  rowProps: (v: SidebarWorkspaceView) => Omit<ComponentProps<typeof SessionRow>, "indented">;
  onUnhide?: (ws: Workspace) => void;
}) {
  if (workspaces.length === 0) return null;
  return (
    <section
      ref={sectionRef}
      data-testid="sidebar-hidden-section"
      aria-label="Hidden sessions"
      className="border-t border-surface-800/60"
    >
      <div className="px-3 pt-2 pb-1 text-[11px] font-mono uppercase tracking-widest text-text-muted">
        Hidden {workspaces.length}
      </div>
      {workspaces.map((workspace) => (
        <div key={workspace.id} className="group flex items-center">
          <div className="min-w-0 flex-1 opacity-60 transition-opacity duration-150 ease-out group-hover:opacity-100">
            <SessionRow {...rowProps({ key: `hidden:${workspace.id}`, workspace })} />
          </div>
          {onUnhide && (
            <button
              type="button"
              aria-label={`Unhide ${workspace.displayName}`}
              title="Unhide"
              data-testid="sidebar-unhide"
              onClick={() => onUnhide(workspace)}
              className="mr-2 shrink-0 rounded-md p-1.5 text-text-dim hover:text-brand-500 hover:bg-surface-700/40 cursor-pointer transition-colors duration-150 ease-out"
            >
              <Eye className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
