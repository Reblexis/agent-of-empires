import { useState, type ReactNode } from "react";
import { sidebarGroupShouldRender, type SidebarGroup, type SidebarWorkspaceView } from "../../lib/sidebarGroups";
import { standingColor, standingSummary } from "../../lib/sessionSignal";
import { workspaceIsSunk } from "../../lib/sidebarSort";
import { descriptionRest, doneSentence, taskTimeLine, windowLabel } from "../../lib/sessionTask";
import { formatMinutes } from "../../lib/taskTree";
import { HoverCardHost, TaskCardBody, TaskRing, WindowBar } from "../TaskRowParts";
import type { SessionResponse } from "../../lib/types";
import type { ListContext } from "./GroupLists";
import { SessionRow } from "./SessionRow";

/** What sits under a row: one small step in, on a rail, so a deep part keeps the width. Every level is drawn alike. */
const RAIL = "ml-2 border-l border-surface-800 pl-0.5";

/** One word on where the card's sessions stand, in their color. */
function Standing({ sessions }: { sessions: SessionResponse[] }) {
  const summary = standingSummary(sessions);
  if (!summary.text) return null;
  return (
    <span
      data-testid="task-card-standing"
      data-kind={summary.kind}
      className="shrink-0 font-semibold"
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
  // A task with nothing under it starts closed; these are the ones he opened.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const drawCard = (card: Card, cardLevel: number): ReactNode => {
    const { group } = card;
    const live = liveOf(group);
    const rows = rowsOf(card);
    const sessions = rows.flatMap((v) => v.subtree ?? v.workspace.sessions);
    const task = group.task ?? { number: null, title: null, progress: null };
    const expanded = ctx.hasFilter || !group.collapsed;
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
    const showsAll = full.has(group.id);
    const standing = standingSummary(sessions);
    const ring = (
      <TaskRing
        percent={task.progress ?? 0}
        done={task.progress === 100}
        running={sessions.some((s) => s.status === "Running")}
        needsYou={standing.kind === "answer"}
      />
    );
    const now = task.slot?.kind === "now";
    const left =
      now && task.timeIn != null && task.windowMinutes != null
        ? { share: task.timeIn / task.windowMinutes, text: `${formatMinutes(task.windowMinutes - task.timeIn)} left` }
        : null;
    const main = live[0]?.isMain ? live[0] : null;
    const under = treeOf(main ? live.slice(1) : live);
    const hasUnder = under.length > 0 || inside.length > 0;
    const hasDetails = task.number != null && (!!criteria || rest.length > 0);
    const open = hasUnder ? expanded : opened.has(group.id);
    const toggle =
      hasUnder || hasDetails ? (
        <button
          type="button"
          data-testid="task-card-toggle"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} what is under ${task.number == null ? "No task" : `#${task.number}`}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!hasUnder)
              setOpened((was) => {
                const next = new Set(was);
                if (!next.delete(group.id)) next.add(group.id);
                return next;
              });
            else if (!ctx.hasFilter) onToggleGroup(group.id);
          }}
          className="flex h-[18px] w-3.5 shrink-0 cursor-pointer items-center justify-center text-text-dim hover:text-text-primary"
        >
          <svg
            aria-hidden
            width="10"
            height="10"
            viewBox="0 0 10 10"
            className={`transition-transform duration-200 ease-out ${open ? "rotate-90" : ""}`}
          >
            <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      ) : (
        <span className="w-3.5 shrink-0" />
      );
    const top = (
      <HoverCardHost
        testId="task-card-top"
        body={
          task.number == null
            ? null
            : () => (
                <TaskCardBody
                  number={task.number}
                  title={task.title ?? mainTitle ?? ""}
                  ring={ring}
                  progress={`${task.progress ?? 0}% done`}
                  doneWhen={task.doneWhen ? doneSentence(task.doneWhen) : null}
                  lines={[
                    [windowLabel(task.startDate, task.dueDate), left?.text].filter(Boolean).join(" · "),
                    time,
                    mainTitle ? `opens ${mainTitle}` : "",
                  ].filter(Boolean)}
                  more={descriptionRest(task.description)}
                />
              )
        }
      >
        <span
          data-testid="task-card-row"
          data-now={now || undefined}
          className={`relative flex items-start gap-1.5 rounded-md ${now ? "-mx-1 -my-0.5 bg-brand-400/10 px-1 py-0.5 before:absolute before:-left-1 before:top-1 before:h-5 before:w-0.5 before:rounded-sm before:bg-brand-400" : ""}`}
        >
          {toggle}
          {task.number == null ? (
            <span className="text-[13px] font-semibold leading-[18px] text-text-secondary">No task</span>
          ) : (
            <>
              {ring}
              {cardLevel === 0 && (
                <span className="shrink-0 font-mono text-[11px] leading-[18px] text-text-dim">{task.number}</span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  className={`break-words text-[13px] leading-[18px] ${task.progress === 100 ? "text-text-dim" : "text-text-primary"} ${cardLevel === 0 ? "font-semibold" : ""}`}
                >
                  {task.title ? (
                    <span data-testid="task-card-title">{task.title}</span>
                  ) : (
                    (mainTitle ?? `#${task.number}`)
                  )}
                </span>
                {left && <WindowBar share={left.share} left={left.text} />}
              </span>
            </>
          )}
          {task.progress != null && (
            <span
              className="ml-auto shrink-0 font-mono text-[11px] leading-[18px] text-text-dim"
              data-testid="task-card-meta"
            >
              {`${task.progress}%`}
            </span>
          )}
        </span>
      </HoverCardHost>
    );
    // Opened: one small line of facts, then the criteria in two lines; a tap shows the rest.
    const facts = (
      <span className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] leading-4 text-text-dim">
        {task.slot && (
          <span data-testid="task-card-slot" data-slot={task.slot.kind} className={now ? "text-brand-400" : ""}>
            {task.slot.label}
          </span>
        )}
        <Standing sessions={sessions} />
        {time && <span data-testid="task-card-time">{time}</span>}
      </span>
    );
    const details = open && task.number != null && (
      <div className="pb-1 pl-5 pr-1 text-xs leading-[17px] text-text-secondary" data-testid="task-card-facts">
        {facts}
        {criteria && (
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
            className={`mt-0.5 w-full cursor-pointer text-left text-text-dim ${showsAll ? "block" : "line-clamp-2"}`}
          >
            {showsAll ? criteria : `Done when: ${doneSentence(task.doneWhen!)}`}
          </button>
        )}
        {showsAll && (
          <div data-testid="task-card-details" className="mt-1 whitespace-pre-line break-words text-text-dim">
            {rest.join("\n")}
          </div>
        )}
      </div>
    );

    return (
      <section
        key={group.id}
        data-testid="task-card"
        data-task={task.number ?? "none"}
        data-level={cardLevel}
        className="rounded-md py-0.5"
      >
        {main ? (
          // The top of the card is the main session itself: its link, its menu, and the card's toggle.
          row(main, { cardTop: top })
        ) : (
          <div data-testid="task-card-header" className="rounded-md px-1.5 py-2">
            {top}
          </div>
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
    <div className="flex flex-col gap-0.5 px-1.5 py-2" data-testid="task-card-list">
      {cardsOf(groups)
        .filter(cardShows)
        .map((card) => drawCard(card, 0))}
    </div>
  );
}
