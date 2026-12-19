import { User } from "lucide-react";
import { TaskBranches } from "./TaskBranches";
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

const branch = "relative pl-[clamp(0px,calc(100%_-_140px),16px)]";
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
 * indented one step per level, and so is a task that is part of another.
 */
export function TaskCardList({
  ctx,
  groups,
  onToggleGroup,
  activeSessions,
}: {
  ctx: ListContext;
  activeSessions?: SessionResponse[];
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
  const selected = (v: SidebarWorkspaceView) =>
    v.workspace.id === ctx.displayedActiveId || !!v.subtree?.some((s) => activeSessions?.some((a) => a.id === s.id));
  const selectedTree = (node: Tree): boolean => selected(node.view) || node.kids.some(selectedTree);
  const drawCard = (card: Card, cardLevel: number, parent?: SidebarGroup["task"]): ReactNode => {
    const { group } = card;
    const live = liveOf(group);
    const rows = rowsOf(card);
    const sessions = rows.flatMap((v) => v.subtree ?? v.workspace.sessions);
    const task = group.task ?? { number: null, title: null, progress: null };
    const expanded = !group.collapsed;
    const onPath = rows.some(selected);
    const inside = card.inside.filter(cardShows);
    const row = (v: SidebarWorkspaceView, extra: object = {}) => (
      <SessionRow key={v.key} {...ctx.rowProps(v)} inCard={{ task: task.number }} {...extra} />
    );
    // A session with subsessions is a card: itself on top, its subsessions inside, one step deeper.
    const draw = (node: Tree, level: number): ReactNode => {
      return (
        <div
          key={node.view.key}
          data-tree-node=""
          data-on-path={selectedTree(node) || undefined}
          className={branch}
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

    const role = main?.role;
    // What reports to a controller: every session under its row, the cards inside it included.
    const reports = role === "Controller" ? sessions.filter((s) => s.id !== main?.workspace.sessions[0]?.id) : [];
    const doneInside = (c: Card): number =>
      c.inside.reduce((n, k) => n + (k.group.task?.done ? 1 : 0) + doneInside(k), 0);
    const workers =
      reports.length > 0 &&
      [
        `${reports.length} ${reports.length === 1 ? "worker" : "workers"}`,
        reports.some((s) => s.status === "Running") &&
          `${reports.filter((s) => s.status === "Running").length} running`,
        doneInside(card) > 0 && `${doneInside(card)} done`,
      ]
        .filter(Boolean)
        .join(" · ");

    const gutter = "relative z-10 flex w-[30px] h-5 shrink-0 justify-center items-center";
    const toggle = hasUnder ? (
      <button
        type="button"
        data-testid="task-card-toggle"
        aria-expanded={expanded}
        aria-label={`${expanded ? "Hide" : "Show"} what is under ${task.number == null ? "No task" : `#${task.number}`}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggleGroup(group.id);
        }}
        className={`${gutter} cursor-pointer before:absolute before:-inset-y-1.5`}
      >
        <span
          data-tree-marker=""
          className={`grid size-[17px] place-items-center rounded-full ${onPath ? "bg-brand-400 text-surface-950" : "bg-surface-800 text-text-secondary"}`}
        >
          <svg
            aria-hidden
            width="13"
            height="13"
            viewBox="0 0 10 10"
            className={`motion-safe:transition-transform duration-200 ease-out ${expanded ? "rotate-90" : ""}`}
          >
            <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </span>
      </button>
    ) : (
      <span aria-hidden className={gutter}>
        <span
          data-tree-marker=""
          className={`rounded-full ${onPath ? "size-3 bg-brand-400 ring-3 ring-brand-400/20" : "size-[7px] bg-text-dim"}`}
        />
      </span>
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
      <span className="flex min-h-5 flex-wrap items-center min-w-0 [overflow-wrap:anywhere] gap-x-1.5 gap-y-1 font-mono text-[11px] leading-4 text-text-secondary max-md:text-xs">
        <button
          type="button"
          data-testid="task-card-number"
          aria-label={`Task details #${task.number}`}
          aria-pressed={showsAll}
          className={`-my-1 inline-flex min-h-7 cursor-pointer items-center rounded hover:bg-surface-700 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-session-active ${onPath ? "text-brand-400" : ""}`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            toggleDetails(group.id);
          }}
        >
          #{task.number}
        </button>
        {role === "Controller" && (
          <span
            data-testid="task-card-role"
            data-role={role}
            className="inline-flex h-[18px] items-center gap-1 rounded-full bg-text-primary pr-[7px] pl-[5px] font-sans text-[11px] font-medium text-surface-950"
          >
            <User size={11} strokeWidth={2.6} aria-hidden />
            {role}
          </span>
        )}
        {role === "Worker" && (
          <span data-testid="task-card-role" data-role={role} className="border-l border-surface-600 pl-1.5 font-sans">
            {role}
          </span>
        )}
        {task.progress === 100 && task.open && <span>Open</span>}
        {progress}
        {deadline && <span className="order-last">Due {deadline}</span>}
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
        <span data-testid="task-card-row" data-now={now || undefined} className="flex items-start rounded-md py-2 pr-2">
          {toggle}
          {task.number == null ? (
            <span className="text-[13px] font-semibold leading-[18px] text-text-secondary">No task</span>
          ) : (
            <span className="min-w-0 flex-1">
              {meta}
              <span className="mt-0.5 block [overflow-wrap:anywhere] text-[13px] leading-[18px] font-medium min-[1440px]:text-sm max-[660px]:text-sm">
                {task.title ? (
                  <span data-testid="task-card-title">{task.title}</span>
                ) : (
                  (mainTitle ?? `#${task.number}`)
                )}
              </span>
              {workers && (
                <span
                  data-testid="task-card-workers"
                  className="mt-0.5 block font-mono text-[11px] leading-4 text-text-dim"
                >
                  {workers}
                </span>
              )}
              {left && <WindowBar share={left.share} left={left.text} />}
              {left && (
                <span className="mt-1 flex flex-wrap justify-between gap-1 font-mono text-[11px] text-text-secondary max-md:text-xs">
                  <span data-testid="task-card-time">{time}</span>
                  {running > 0 && <span className="text-status-running">● {running} working</span>}
                </span>
              )}
            </span>
          )}
        </span>
      </HoverCardHost>
    );

    const facts = (
      <span className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] leading-4 text-text-dim">
        {task.slot && !shared && (
          <span data-testid="task-card-slot" data-slot={task.slot.kind} className={now ? "text-brand-400" : ""}>
            {task.slot.label}
          </span>
        )}
        <Standing sessions={sessions} />
        {time && !shared && !left && <span data-testid="task-card-time">{time}</span>}
      </span>
    );
    const details = showsAll && task.number != null && (
      <div
        className="pb-2 pr-1 pl-[30px] text-xs leading-[17px] text-text-secondary [overflow-wrap:anywhere]"
        data-testid="task-card-facts"
      >
        {facts}
        {criteria && (
          <button
            type="button"
            data-testid="task-card-done-when"
            aria-expanded={showsAll}
            onClick={() => toggleDetails(group.id)}
            className="mt-0.5 block w-full cursor-pointer text-left text-text-secondary"
          >
            {criteria}
          </button>
        )}
        <div data-testid="task-card-details" className="mt-1 whitespace-pre-line break-words text-text-secondary">
          {rest.join("\n")}
        </div>
      </div>
    );

    return (
      <section
        key={group.id}
        data-testid="task-card"
        data-task={task.number ?? "none"}
        data-level={cardLevel}
        data-tree-node=""
        data-on-path={onPath || undefined}
        className={cardLevel ? branch : "relative mb-1"}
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
    <div className="relative flex flex-col px-[10px] py-2 @container" data-testid="task-card-list">
      <TaskBranches />
      {cardsOf(groups)
        .filter(cardShows)
        .map((card) => drawCard(card, 0))}
    </div>
  );
}
