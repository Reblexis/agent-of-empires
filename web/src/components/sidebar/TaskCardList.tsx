import type { ReactNode } from "react";
import { sidebarGroupShouldRender, type SidebarGroup, type SidebarWorkspaceView } from "../../lib/sidebarGroups";
import { standingColor, standingSummary } from "../../lib/sessionSignal";
import { workspaceIsSunk } from "../../lib/sidebarSort";
import type { SessionResponse } from "../../lib/types";
import type { ListContext } from "./GroupLists";
import { SessionRow } from "./SessionRow";

const EDGE_NEUTRAL = "var(--color-surface-700)";

/** One word on where the card's sessions stand, in their color. */
function Standing({ sessions }: { sessions: SessionResponse[] }) {
  const summary = standingSummary(sessions);
  if (!summary.text) return null;
  return (
    <span
      data-testid="task-card-standing"
      data-kind={summary.kind}
      className="shrink-0 text-[11.5px] font-semibold"
      style={{ color: standingColor(sessions) ?? undefined }}
    >
      {summary.text}
    </span>
  );
}

/** A parent with its subsessions: the same card look, inside the task's card. */
function SubsessionCard({ sessions, children }: { sessions: SessionResponse[]; children: ReactNode }) {
  return (
    <div
      data-testid="subsession-card"
      className="my-1 rounded-lg border-l-[3px] bg-surface-900/60 py-0.5 pl-1 pr-0.5"
      style={{ borderLeftColor: standingColor(sessions) ?? EDGE_NEUTRAL }}
    >
      {children}
    </div>
  );
}

/**
 * The by-task list as cards (docs/guides/session-tasks.md): a task on top with where it stands, its title in
 * full and its progress, its sessions inside; a session with subsessions is a card inside it.
 */
export function TaskCardList({
  ctx,
  groups,
  onToggleGroup,
}: {
  ctx: ListContext;
  groups: SidebarGroup[];
  onToggleGroup: (groupId: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2.5 px-2 py-2" data-testid="task-card-list">
      {groups.filter(sidebarGroupShouldRender).map((group) => {
        const live = group.workspaces.filter((v) => !workspaceIsSunk(v.workspace));
        const sessions = live.flatMap((v) => v.subtree ?? v.workspace.sessions);
        const task = group.task ?? { number: null, title: null, progress: null };
        const expanded = ctx.hasFilter || !group.collapsed;
        const count = live.length;
        const row = (v: SidebarWorkspaceView) => (
          <SessionRow key={v.key} {...ctx.rowProps(v)} inCard={{ task: task.number }} />
        );
        // A parent row and the subsession rows that follow it form one inner card.
        const body: ReactNode[] = [];
        for (let i = 0; i < live.length; i++) {
          const v = live[i]!;
          if (!v.subsessionCount) {
            body.push(row(v));
            continue;
          }
          const subs: SidebarWorkspaceView[] = [];
          while (live[i + 1]?.isSubsession) subs.push(live[++i]!);
          const family = v.subtree ?? [...v.workspace.sessions, ...subs.flatMap((s) => s.workspace.sessions)];
          body.push(
            <SubsessionCard key={`card-${v.key}`} sessions={family}>
              {row(v)}
              {subs.length > 0 && <div className="ml-3 border-l border-surface-700/70 pl-1">{subs.map(row)}</div>}
            </SubsessionCard>,
          );
        }
        return (
          <section
            key={group.id}
            data-testid="task-card"
            data-task={task.number ?? "none"}
            className={`rounded-xl px-2 pb-1.5 pt-2 ${
              task.number == null ? "border border-dashed border-surface-700" : "border-l-[3px] bg-surface-800/50"
            }`}
            style={task.number == null ? undefined : { borderLeftColor: standingColor(sessions) ?? EDGE_NEUTRAL }}
          >
            <button
              type="button"
              data-testid="task-card-header"
              aria-expanded={expanded}
              onClick={() => !ctx.hasFilter && onToggleGroup(group.id)}
              className="block w-full cursor-pointer rounded-md px-1.5 pb-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span className="flex items-center gap-2">
                {task.number == null ? (
                  <span className="text-[13px] font-semibold text-text-secondary">No task</span>
                ) : (
                  <span className="font-mono text-[11.5px] text-text-secondary">#{task.number}</span>
                )}
                <Standing sessions={sessions} />
                <span className="ml-auto shrink-0 text-[11.5px] text-text-secondary" data-testid="task-card-meta">
                  {task.progress != null ? `${task.progress}%` : `${count} session${count === 1 ? "" : "s"}`}
                </span>
              </span>
              {task.title && (
                <span
                  data-testid="task-card-title"
                  className="mt-0.5 block break-words text-[15px] font-semibold leading-snug text-text-primary"
                >
                  {task.title}
                </span>
              )}
              {task.progress != null && (
                <span className="mt-1.5 block h-[3px] rounded bg-surface-700/70" aria-hidden="true">
                  <span className="block h-[3px] rounded bg-text-secondary" style={{ width: `${task.progress}%` }} />
                </span>
              )}
            </button>
            {expanded && <div className="mt-0.5">{body}</div>}
          </section>
        );
      })}
    </div>
  );
}
