import { useState, type ReactNode } from "react";
import { sidebarGroupShouldRender, type SidebarGroup, type SidebarWorkspaceView } from "../../lib/sidebarGroups";
import { standingColor, standingSummary } from "../../lib/sessionSignal";
import { workspaceIsSunk } from "../../lib/sidebarSort";
import { descriptionRest, doneSentence, taskTimeLine, windowLabel } from "../../lib/sessionTask";
import type { SessionResponse } from "../../lib/types";
import type { ListContext } from "./GroupLists";
import { SessionRow } from "./SessionRow";

const EDGE_NEUTRAL = "var(--color-surface-700)";
/** What sits under a row: one step in, on a rail. Every level of the tree is drawn alike. */
const RAIL = "ml-2.5 border-l border-surface-700/70 pl-1.5";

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

interface Tree {
  view: SidebarWorkspaceView;
  kids: Tree[];
}

/** The rows of one card as a tree, from their pre-order list and depths. */
function treeOf(views: SidebarWorkspaceView[]): Tree[] {
  const roots: Tree[] = [];
  const path: Tree[] = [];
  const base = views[0]?.depth ?? 0;
  for (const view of views) {
    const depth = Math.max(0, (view.depth ?? 0) - base);
    const node: Tree = { view, kids: [] };
    path.length = Math.min(path.length, depth);
    const parent = path[path.length - 1];
    if (parent) parent.kids.push(node);
    else roots.push(node);
    path.push(node);
  }
  return roots;
}

interface Card {
  group: SidebarGroup;
  inside: Card[];
}

/** The cards as a tree: a card whose parent task's card is in the list sits inside it, in the list's order. */
function cardsOf(groups: SidebarGroup[]): Card[] {
  const byTask = new Map<number, Card>();
  const cards = groups.map((group) => {
    const card: Card = { group, inside: [] };
    if (group.task?.number != null) byTask.set(group.task.number, card);
    return card;
  });
  const roots: Card[] = [];
  for (const card of cards) {
    const parent = card.group.task?.parent == null ? undefined : byTask.get(card.group.task.parent);
    if (parent && parent !== card) parent.inside.push(card);
    else roots.push(card);
  }
  return roots;
}

const liveOf = (group: SidebarGroup) => group.workspaces.filter((v) => !workspaceIsSunk(v.workspace));
const cardShows = (card: Card): boolean => sidebarGroupShouldRender(card.group) || card.inside.some(cardShows);
/** A card's live rows and those of the cards inside it. */
const rowsOf = (card: Card): SidebarWorkspaceView[] => [...liveOf(card.group), ...card.inside.flatMap(rowsOf)];

/**
 * The by-task list as cards (docs/guides/session-tasks.md): the top of a card is the task's main session with the
 * task's number, standing, title and progress above its own line; any session with subsessions is the same card,
 * one step smaller per level, and so is a task that is part of another.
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
  const [full, setFull] = useState<ReadonlySet<string>>(() => new Set());
  const drawCard = (card: Card, cardLevel: number): ReactNode => {
    const { group } = card;
    const live = liveOf(group);
    const rows = rowsOf(card);
    const sessions = rows.flatMap((v) => v.subtree ?? v.workspace.sessions);
    const task = group.task ?? { number: null, title: null, progress: null };
    const expanded = ctx.hasFilter || !group.collapsed;
    const count = rows.length;
    const inside = card.inside.filter(cardShows);
    const row = (v: SidebarWorkspaceView, extra: object = {}) => (
      <SessionRow key={v.key} {...ctx.rowProps(v)} inCard={{ task: task.number }} {...extra} />
    );
    // A session with subsessions is a card: itself on top, its subsessions inside, one step smaller.
    const draw = (node: Tree, level: number): ReactNode => {
      if (node.kids.length === 0) return row(node.view);
      return (
        <div key={`card-${node.view.key}`} data-testid="subsession-card" data-level={level}>
          {row(node.view)}
          <div className={RAIL}>{node.kids.map((kid) => draw(kid, level + 1))}</div>
        </div>
      );
    };

    const time = taskTimeLine(task);
    const mainTitle = live[0]?.isMain ? live[0].workspace.sessions[0]?.title : undefined;
    const criteria = task.doneWhen ? `Done when: ${task.doneWhen}` : "";
    // Everything else the planner knows of the task, after its criteria.
    const rest = [
      windowLabel(task.startDate, task.dueDate),
      [task.progress != null ? `${task.progress}% done` : "", time].filter(Boolean).join(" · "),
      mainTitle ? `Main session: ${mainTitle}` : "",
      descriptionRest(task.description),
    ].filter(Boolean);
    const hover = [criteria, ...rest].filter(Boolean).join("\n") || undefined;
    const showsAll = full.has(group.id);
    const top = (
      <span className="block px-0.5 pb-0.5" data-testid="task-card-top" title={hover}>
        <span className="flex items-start gap-2">
          {task.number == null ? (
            <span className="text-[13px] font-semibold text-text-secondary">No task</span>
          ) : (
            <span className="min-w-0 flex-1 break-words text-[13.5px] font-semibold leading-snug text-text-primary">
              <span className="mr-1.5 font-mono text-[11.5px] font-normal text-text-secondary">#{task.number}</span>
              {task.title && <span data-testid="task-card-title">{task.title}</span>}
            </span>
          )}
          {task.progress != null && (
            <span
              className="ml-auto shrink-0 pt-px font-mono text-[11.5px] text-text-secondary"
              data-testid="task-card-meta"
            >
              {`${task.progress}%`}
            </span>
          )}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-text-secondary">
          {task.slot && (
            <span
              data-testid="task-card-slot"
              data-slot={task.slot.kind}
              className={
                task.slot.kind === "now"
                  ? "shrink-0 rounded bg-brand-600 px-1 text-[10px] font-bold uppercase tracking-wide text-surface-950"
                  : "shrink-0"
              }
            >
              {task.slot.label}
            </span>
          )}
          <Standing sessions={sessions} />
          {time && (
            <span className="font-mono" data-testid="task-card-time">
              {time}
            </span>
          )}
        </span>
      </span>
    );
    const details = expanded && (criteria || rest.length > 0) && (
      <div className="px-2 pb-1 text-[11.5px] leading-snug text-text-secondary">
        <button
          type="button"
          data-testid="task-card-done-when"
          aria-expanded={showsAll}
          onClick={() =>
            setFull((was) => {
              const next = new Set(was);
              if (!next.delete(group.id)) next.add(group.id);
              return next;
            })
          }
          className={`w-full cursor-pointer text-left ${showsAll ? "block" : "line-clamp-2"}`}
        >
          {showsAll ? criteria || "Details" : task.doneWhen ? `Done when: ${doneSentence(task.doneWhen)}` : "Details"}
        </button>
        {showsAll && (
          <div data-testid="task-card-details" className="mt-1 whitespace-pre-line break-words text-text-dim">
            {rest.join("\n")}
          </div>
        )}
      </div>
    );

    const main = live[0]?.isMain ? live[0] : null;
    const under = treeOf(main ? live.slice(1) : live);
    const hasUnder = under.length > 0 || inside.length > 0;
    return (
      <section
        key={group.id}
        data-testid="task-card"
        data-task={task.number ?? "none"}
        data-level={cardLevel}
        className={`rounded-lg border-l-[3px] px-1.5 py-1 ${task.slot?.kind === "now" ? "ring-1 ring-brand-500/80" : ""}`}
        style={{ borderLeftColor: (task.number != null && standingColor(sessions)) || EDGE_NEUTRAL }}
      >
        {main ? (
          // The top of the card is the main session itself: its link, its menu, and the card's toggle.
          row(main, {
            cardTop: top,
            signalSessions: expanded ? undefined : sessions,
            subsessions: hasUnder
              ? { count: count - 1, hidden: !expanded, onToggle: () => onToggleGroup(group.id) }
              : undefined,
          })
        ) : (
          <button
            type="button"
            data-testid="task-card-header"
            aria-expanded={expanded}
            onClick={() => !ctx.hasFilter && onToggleGroup(group.id)}
            className="block w-full cursor-pointer rounded-md px-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {top}
          </button>
        )}
        {details}
        {expanded && hasUnder && (
          <div className={RAIL}>
            {under.map((node) => draw(node, 1))}
            {inside.map((kid) => drawCard(kid, cardLevel + 1))}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="flex flex-col gap-2.5 px-2 py-2" data-testid="task-card-list">
      {cardsOf(groups)
        .filter(cardShows)
        .map((card) => drawCard(card, 0))}
    </div>
  );
}
