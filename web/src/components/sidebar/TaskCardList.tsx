import type { ReactNode } from "react";
import { sidebarGroupShouldRender, type SidebarGroup, type SidebarWorkspaceView } from "../../lib/sidebarGroups";
import { standingColor, standingSummary } from "../../lib/sessionSignal";
import { workspaceIsSunk } from "../../lib/sidebarSort";
import type { SessionResponse } from "../../lib/types";
import type { ListContext } from "./GroupLists";
import { SessionRow } from "./SessionRow";

const EDGE_NEUTRAL = "var(--color-surface-700)";
/** Each level of nesting is drawn one step smaller, down to a floor that stays readable. */
const STEP = 0.95;
const SMALLEST_LEVEL = 4;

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

const sessionsOf = (node: Tree): SessionResponse[] => [
  ...(node.view.subtree ?? node.view.workspace.sessions),
  ...node.kids.flatMap(sessionsOf),
];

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
        <div
          key={`card-${node.view.key}`}
          data-testid="subsession-card"
          data-level={level}
          className="my-1 rounded-lg border-l-[3px] bg-surface-900/60 py-0.5 pl-1 pr-0.5"
          style={{ borderLeftColor: standingColor(sessionsOf(node)) ?? EDGE_NEUTRAL }}
        >
          {row(node.view)}
          <div
            className="ml-2 border-l border-surface-700/70 pl-1"
            style={level < SMALLEST_LEVEL ? { zoom: STEP } : undefined}
          >
            {node.kids.map((kid) => draw(kid, level + 1))}
          </div>
        </div>
      );
    };

    const top = (
      <span className="block px-0.5 pb-1" data-testid="task-card-top">
        <span className="flex items-center gap-2">
          {task.number == null ? (
            <span className="text-[13px] font-semibold text-text-secondary">No task</span>
          ) : (
            <span className="font-mono text-[11.5px] text-text-secondary">#{task.number}</span>
          )}
          {task.slot && (
            <span
              data-testid="task-card-slot"
              data-slot={task.slot.kind}
              className={
                task.slot.kind === "now"
                  ? "shrink-0 rounded bg-brand-600 px-1 text-[10.5px] font-bold uppercase tracking-wide text-surface-950"
                  : "shrink-0 text-[11.5px] text-text-secondary"
              }
            >
              {task.slot.label}
            </span>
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
      </span>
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
        className={`rounded-xl px-2 pb-1.5 pt-2 ${
          task.number == null
            ? "border border-dashed border-surface-700"
            : `border-l-[3px] ${cardLevel === 0 ? "bg-surface-800/50" : "my-1.5 bg-surface-900/60"}`
        } ${task.slot?.kind === "now" ? "ring-1 ring-brand-500/80" : ""}`}
        style={task.number == null ? undefined : { borderLeftColor: standingColor(sessions) ?? EDGE_NEUTRAL }}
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
        {expanded && hasUnder && (
          <div className="mt-0.5" style={main ? { zoom: STEP } : undefined}>
            {under.map((node) => draw(node, 1))}
            {inside.length > 0 && (
              // A task inside this one is the same card, one step smaller per level.
              <div style={!main && cardLevel < SMALLEST_LEVEL ? { zoom: STEP } : undefined}>
                {inside.map((kid) => drawCard(kid, cardLevel + 1))}
              </div>
            )}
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
