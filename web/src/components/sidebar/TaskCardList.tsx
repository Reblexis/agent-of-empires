import { CornerDownRight, Network } from "lucide-react";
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

function branch(level: number) {
  if (!level) return "mb-2";
  if (level > 4) return "border-t border-surface-800";
  const indent =
    level === 1
      ? "pl-[34px] [--rail:17px] @max-[230px]:pl-3 @max-[230px]:[--rail:6px]"
      : level === 2
        ? "pl-[25px] [--rail:10px] @max-[230px]:pl-2 @max-[230px]:[--rail:4px]"
        : "pl-2 [--rail:3px]";
  return `relative ${indent} [&+section]:border-t [&+section]:border-surface-700/60 before:absolute before:left-(--rail) before:top-0 before:h-5 before:w-(--rail) before:rounded-bl-md before:border-b before:border-l before:border-surface-600 after:absolute after:inset-y-0 after:left-(--rail) after:border-l after:border-surface-600 last:after:hidden`;
}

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
  const toggleDetails = (id: string) =>
    setFull((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const drawCard = (card: Card, cardLevel: number, parent?: SidebarGroup["task"]): ReactNode => {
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
      return (
        <div
          key={node.view.key}
          className={branch(cardLevel + level)}
          data-testid={node.kids.length ? "subsession-card" : undefined}
          data-level={level}
        >
          {row(node.view)}
          {node.kids.map((kid) => draw(kid, level + 1))}
        </div>
      );
    };

    const shared =
      !!parent &&
      !!(task.startDate || task.dueDate) &&
      task.startDate === parent.startDate &&
      task.dueDate === parent.dueDate;
    const deadline = parent && task.dueDate && task.dueDate !== parent.dueDate ? windowLabel(null, task.dueDate) : null;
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
        done={!!task.done}
        running={sessions.some((s) => s.status === "Running")}
        needsYou={standing.kind === "answer"}
      />
    );
    const now = task.slot?.kind === "now";
    const left =
      now &&
      !shared &&
      task.timeIn != null &&
      task.windowMinutes != null &&
      task.windowMinutes > 0 &&
      task.timeIn <= task.windowMinutes
        ? { share: task.timeIn / task.windowMinutes, text: `${formatMinutes(task.windowMinutes - task.timeIn)} left` }
        : null;
    const main = live[0]?.isMain ? live[0] : null;
    const under = treeOf(main ? live.slice(1) : live);
    const hasUnder = under.length > 0 || inside.length > 0;
    const hasDetails = task.number != null && (!!criteria || rest.length > 0);

    const role = main?.role;
    const prominent = !cardLevel || role === "Controller";
    const gutter = !cardLevel ? "w-[38px] md:w-[37px]" : "w-[33px] md:w-7";
    const toggle = hasUnder ? (
      <button
        type="button"
        data-testid="task-card-toggle"
        aria-expanded={expanded}
        aria-label={`${expanded ? "Hide" : "Show"} what is under ${task.number == null ? "No task" : `#${task.number}`}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!ctx.hasFilter) onToggleGroup(group.id);
        }}
        className={`flex ${gutter} -my-2 h-9 shrink-0 cursor-pointer items-center justify-center text-text-secondary hover:text-text-primary`}
      >
        <svg
          aria-hidden
          width="14"
          height="14"
          viewBox="0 0 10 10"
          className={`transition-transform duration-200 ease-out ${expanded ? "rotate-90" : ""}`}
        >
          <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    ) : (
      <span aria-hidden className={`${gutter} shrink-0`} />
    );
    const running = sessions.filter((s) => s.status === "Running").length;
    const progress = (
      <span
        className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-[11px] leading-[18px] text-text-secondary max-md:text-xs"
        aria-label={task.done ? "Done" : undefined}
      >
        {ring}
        {task.progress != null && <span data-testid="task-card-meta">{task.progress}%</span>}
      </span>
    );
    const meta = task.number != null && (
      <span className="flex flex-wrap items-center min-w-0 [overflow-wrap:anywhere] gap-x-1.5 gap-y-1 font-mono text-[11px] leading-4 text-text-secondary max-md:text-xs">
        {role && (
          <span
            className={`inline-flex items-center gap-1 font-sans text-xs ${role === "Controller" ? "font-semibold text-brand-400" : "font-medium"}`}
          >
            {role === "Controller" ? <Network size={15} aria-hidden /> : <CornerDownRight size={13} aria-hidden />}
            {role}
          </span>
        )}
        {hasDetails ? (
          <button
            type="button"
            data-testid="task-card-number"
            aria-label={`Task details #${task.number}`}
            aria-pressed={showsAll}
            className="-my-1 inline-flex min-h-7 min-w-8 cursor-pointer items-center justify-center rounded px-0.5 hover:bg-surface-700 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-session-active max-md:min-h-10 max-md:min-w-10"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              toggleDetails(group.id);
            }}
          >
            #{task.number}
          </button>
        ) : (
          <span>#{task.number}</span>
        )}
        {!prominent && progress}
        {task.progress === 100 && task.open && <span>Open</span>}
        {deadline && <span>Due {deadline}</span>}
        {live.length > 1 && !prominent && <span>{live.length} sessions</span>}
        {!prominent && running > 0 && <span className="text-status-running">● Working</span>}
      </span>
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
          className={`flex items-start ${!cardLevel ? "rounded-lg py-3 pr-3" : "pr-1 py-3 md:py-2.5"}`}
        >
          {toggle}
          {task.number == null ? (
            <span className="text-[13px] font-semibold leading-[18px] text-text-secondary">No task</span>
          ) : (
            <span className="min-w-0 flex-1">
              {prominent && (
                <span className="flex items-start gap-1 @max-[230px]:flex-wrap">
                  {meta}
                  {progress}
                </span>
              )}
              <span className="flex items-start gap-1.5 @max-[230px]:flex-wrap">
                <span
                  className={`min-w-0 flex-1 @max-[230px]:basis-full [overflow-wrap:anywhere] ${prominent ? "mt-1.5 text-[19px] leading-6 font-semibold tracking-tight md:text-[18px] md:leading-[23px]" : cardLevel === 1 ? "text-[15px] font-medium leading-5 md:text-[14px] md:leading-[19px]" : "text-[14px] font-medium leading-[19px] md:text-[13px] md:leading-[18px]"} ${task.done ? "text-text-secondary font-normal!" : "text-text-primary"}`}
                >
                  {task.title ? (
                    <span data-testid="task-card-title">{task.title}</span>
                  ) : (
                    (mainTitle ?? `#${task.number}`)
                  )}
                </span>
              </span>
              {!prominent && <span className="mt-1 block">{meta}</span>}
              {left && <WindowBar share={left.share} left={left.text} />}
              {prominent && (left || running > 0) && (
                <span className="mt-1 flex flex-wrap justify-between gap-1 font-mono text-[11px] text-text-secondary max-md:text-xs">
                  {left && <span data-testid="task-card-time">{time}</span>}
                  {running > 0 && <span className="text-status-running">● {running} working</span>}
                </span>
              )}
            </span>
          )}
        </span>
      </HoverCardHost>
    );
    // Opened: one small line of facts, then the criteria in two lines; a tap shows the rest.
    const facts = (
      <span className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] leading-4 text-text-dim">
        {task.slot && !shared && (
          <span data-testid="task-card-slot" data-slot={task.slot.kind} className={now ? "text-brand-400" : ""}>
            {task.slot.label}
          </span>
        )}
        {standing.kind !== "working" || !running ? <Standing sessions={sessions} /> : null}
        {time && !shared && !(prominent && left) && <span data-testid="task-card-time">{time}</span>}
      </span>
    );
    const details = (showsAll || (hasUnder && expanded)) && task.number != null && (
      <div
        className={`pb-1 pr-1 text-xs leading-[17px] text-text-secondary ${cardLevel ? "pl-[33px] md:pl-7" : "pl-[38px] md:pl-[37px]"}`}
        data-testid="task-card-facts"
      >
        {facts}
        {criteria && (
          <button
            type="button"
            data-testid="task-card-done-when"
            aria-expanded={showsAll}
            onClick={() => toggleDetails(group.id)}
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
        className={branch(cardLevel)}
      >
        {main ? (
          // The top of the card is the main session itself: its link, its menu, and the card's toggle.
          row(main, { cardTop: top })
        ) : (
          <div data-testid="task-card-header" className="rounded-md">
            {top}
          </div>
        )}
        {details}
        {expanded && hasUnder && (
          <>
            {under.map((node) => draw(node, 1))}
            {inside.map((kid) => drawCard(kid, cardLevel + 1, task.startDate || task.dueDate ? task : parent))}
          </>
        )}
      </section>
    );
  };

  return (
    <div className="flex flex-col px-[14px] md:px-3 py-2 @container" data-testid="task-card-list">
      {cardsOf(groups)
        .filter(cardShows)
        .map((card) => drawCard(card, 0))}
    </div>
  );
}
