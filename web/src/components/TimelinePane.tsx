import { useEffect, useMemo, useRef, useState } from "react";
import { getPlannerTimeline, setPlannerTaskStatus } from "../lib/api";
import { bound, validPlannerSnapshot, wallNow, type PlannerSnapshot } from "../lib/plannerTimeline";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import { requestOpenSession } from "../lib/sessionRoute";
import { descriptionRest, doneSentence, windowLabel } from "../lib/sessionTask";
import {
  buildTaskTree,
  formatMinutes,
  orderParts,
  orphans,
  rowFacts,
  timelineSections,
  type TaskNode,
} from "../lib/taskTree";
import type { SessionResponse } from "../lib/types";
import { ReplaySection } from "./ReplaySection";

const REPLAY_SHOWN = true;
import { TaskCardBody, TaskRing, WindowBar } from "./TaskRowParts";
import { useHoverCard } from "../hooks/useHoverCard";
import { useOwnSeconds } from "../hooks/useTaskGroups";

const NO_SESSIONS: SessionResponse[] = [];
const VIEW_KEY = "aoe.timeline.view";

interface RowContext {
  now: string;
  timeZone: string;
  /** The task on now and every task above it: open at first. */
  open: ReadonlySet<number>;
  /** Open workers nobody works on and no slot of his is coming for. */
  orphans: ReadonlySet<number>;
  /** The folded rows he opened, `<task>:workers` or `<task>:done`. */
  unfolded: ReadonlySet<string>;
  toggleFold: (key: string) => void;
  /** The toggles he has set: open shows the details and every part. */
  shown: ReadonlyMap<number, boolean>;
  toggle: (task: number, show: boolean) => void;
  /** Rows whose details he opened in full. */
  full: ReadonlySet<number>;
  toggleFull: (task: number) => void;
  /** Writes a task's state to the planner; null where the daemon cannot. */
  mark: ((task: number, status: MarkStatus, was: string) => void) | null;
}

type MarkStatus = "done" | "missed" | "open";
/** The last mark: what it wrote, what the task was before, and whether the planner took it. */
interface Mark {
  task: number;
  status: MarkStatus;
  was: string;
  saved: boolean;
}

/** A row's state before he touches it: the task on now and every task above it open, every other closed. */
function rowOpen(node: TaskNode, ctx: RowContext): boolean {
  return ctx.shown.get(node.task.number) ?? ctx.open.has(node.task.number);
}

/** One task of the tree; every depth draws this row (docs/guides/web-dashboard.md, "Planner timeline"). */
function TaskRow({ node, depth, ctx }: { node: TaskNode; depth: number; ctx: RowContext }) {
  const { task } = node;
  const facts = rowFacts(node, ctx.now, ctx.timeZone, depth === 0);
  const criteria = task.doneWhen ? `Done when: ${task.doneWhen}` : "";
  const details = [
    windowLabel(task.startDate, task.dueDate),
    [
      `${node.percent}% done`,
      node.ownSeconds != null && node.ownSeconds >= 30 ? `you ${formatMinutes(node.ownSeconds / 60)}` : "",
      [facts.timeIn, facts.timeLeft].filter(Boolean).join(" · "),
    ]
      .filter(Boolean)
      .join(" · "),
    node.main ? `Main session: ${node.main.title}` : "",
  ].filter(Boolean);
  const hasParts = node.parts.length > 0;
  const expandable = hasParts || !!criteria;
  const open = expandable && rowOpen(node, ctx);
  const orphan = ctx.orphans.has(task.number);
  const parts = orderParts(node, ctx.now);
  const showsAll = ctx.full.has(task.number);
  const titleTone = node.done ? "text-text-dim" : "text-text-primary";
  const title = `text-[13px] leading-[18px] break-words flex-1 min-w-0 text-left ${titleTone} ${depth === 0 ? "font-semibold" : ""}`;
  const window = !facts.on && facts.meta[0]?.match(/\d\d:\d\d/) ? facts.meta[0] : null;
  const factLine = [
    facts.working,
    node.here ? "here" : null,
    ...facts.meta.filter((m) => m !== window),
    facts.on ? facts.timeIn : [facts.timeIn, facts.timeLeft].filter(Boolean).join(" · ") || null,
  ].filter(Boolean);
  const ring = (
    <TaskRing percent={node.percent} done={node.done} running={node.working > 0} needsYou={needsYou(node)} />
  );
  const due = bound(task.dueDate, true);
  const canMiss = !!ctx.mark && !node.done && task.status !== "missed" && !!due && due < ctx.now;
  const hover = useHoverCard(() => <TimelinePreview node={node} details={details} />);
  return (
    <li data-testid={`timeline-task-${task.number}`}>
      <div
        {...hover.handlers}
        className={`relative flex items-start gap-1.5 rounded-md px-1.5 py-[13px] md:py-1.5 ${
          facts.on
            ? "bg-brand-400/10 before:absolute before:left-0 before:top-1.5 before:h-5 before:w-0.5 before:rounded-sm before:bg-brand-400"
            : node.here
              ? "bg-surface-800"
              : ""
        }`}
      >
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} #${task.number}${hasParts ? " and its subtasks" : ""}`}
            className="flex h-[18px] w-3.5 shrink-0 cursor-pointer items-center justify-center text-text-dim hover:text-text-primary"
            onClick={() => ctx.toggle(task.number, !open)}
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
        )}
        {ctx.mark ? (
          <button
            type="button"
            aria-label={node.done ? `Open #${task.number} again` : `Mark #${task.number} done`}
            className="-m-2 shrink-0 cursor-pointer rounded-full p-2 hover:bg-surface-800"
            onClick={() => ctx.mark!(task.number, node.done ? "open" : "done", task.status)}
          >
            {ring}
          </button>
        ) : (
          ring
        )}
        {depth === 0 && (
          <span className="shrink-0 font-mono text-[11px] leading-[18px] text-text-dim">{task.number}</span>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {node.main ? (
            <button
              type="button"
              className={`${title} cursor-pointer hover:underline`}
              onClick={() => requestOpenSession(node.main!.id)}
            >
              {task.title}
            </button>
          ) : (
            <div className={title}>{task.title}</div>
          )}
          {facts.on && facts.share != null && facts.timeLeft ? (
            <WindowBar share={facts.share} left={facts.timeLeft} />
          ) : (
            (window || facts.soon || orphan) && (
              <span className="mt-0.5 font-mono text-[11px] leading-[14px] text-text-dim">
                {[window, facts.soon].filter(Boolean).join(" · ")}
                {orphan && <span className="text-status-error">{window || facts.soon ? " · " : ""}orphan</span>}
              </span>
            )
          )}
        </div>
        {canMiss && (
          <button
            type="button"
            aria-label={`Mark #${task.number} missed`}
            className="-my-2 shrink-0 cursor-pointer rounded px-1 py-2 font-mono text-[11px] leading-[18px] text-text-dim hover:text-status-error"
            onClick={() => ctx.mark!(task.number, "missed", task.status)}
          >
            missed
          </button>
        )}
        <span
          className={`shrink-0 font-mono text-[11px] leading-[18px] ${node.done ? "text-text-dim" : "text-text-secondary"}`}
        >
          {node.percent}%
        </span>
        {hover.card}
      </div>
      {open && (
        <div className="ml-2 border-l border-surface-800 pl-0.5">
          {(factLine.length > 0 || criteria) && (
            <div className="pb-1 pl-5 pr-1">
              {factLine.length > 0 && (
                <div className="font-mono text-[11px] leading-4 text-text-dim">{factLine.join(" · ")}</div>
              )}
              {criteria && (
                <button
                  type="button"
                  data-testid={`timeline-task-details-${task.number}`}
                  aria-expanded={showsAll}
                  className="mt-0.5 block w-full cursor-pointer text-left text-xs leading-[17px] text-text-dim"
                  onClick={() => ctx.toggleFull(task.number)}
                >
                  <span className={`break-words ${showsAll ? "block whitespace-pre-line" : "line-clamp-2"}`}>
                    {showsAll
                      ? [criteria, ...details].join("\n")
                      : task.doneWhen
                        ? `Done when: ${doneSentence(task.doneWhen)}`
                        : details[0]}
                  </span>
                </button>
              )}
            </div>
          )}
          {hasParts && (
            <ol>
              {parts.lead.map((part) => (
                <TaskRow key={part.task.number} node={part} depth={depth + 1} ctx={ctx} />
              ))}
              <FoldedRow
                id={`${task.number}:workers`}
                label={`${parts.workers.length} background task${parts.workers.length === 1 ? "" : "s"}`}
                extra={parts.workers.reduce((n, p) => n + p.working, 0)}
                orphaned={parts.workers.filter((p) => ctx.orphans.has(p.task.number)).length}
                nodes={parts.workers}
                depth={depth}
                ctx={ctx}
              />
              <FoldedRow
                id={`${task.number}:ended`}
                label={`${parts.ended.length} ended`}
                extra={parts.ended.reduce((n, p) => n + p.working, 0)}
                orphaned={0}
                nodes={parts.ended}
                depth={depth}
                ctx={ctx}
              />
              <FoldedRow
                id={`${task.number}:done`}
                label={`${parts.done.length} done`}
                extra={0}
                orphaned={0}
                nodes={parts.done}
                depth={depth}
                ctx={ctx}
              />
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

/** Worker or done parts as one row that opens on a tap (docs/guides/web-dashboard.md, "Planner timeline"). */
function FoldedRow({
  id,
  label,
  extra,
  orphaned,
  nodes,
  depth,
  ctx,
}: {
  id: string;
  label: string;
  /** Running sessions inside. */
  extra: number;
  orphaned: number;
  nodes: TaskNode[];
  depth: number;
  ctx: RowContext;
}) {
  if (nodes.length === 0) return null;
  const open = ctx.unfolded.has(id);
  return (
    <li data-testid={`timeline-fold-${id}`}>
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-11 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-text-secondary hover:bg-surface-800 md:min-h-8"
        onClick={() => ctx.toggleFold(id)}
      >
        <svg
          aria-hidden
          width="10"
          height="10"
          viewBox="0 0 10 10"
          className={`ml-0.5 shrink-0 text-text-dim transition-transform duration-200 ease-out ${open ? "rotate-90" : ""}`}
        >
          <path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span>
          {label}
          {extra > 0 && <span className="text-status-running"> · {extra} working</span>}
          {orphaned > 0 && (
            <span className="text-status-error">
              {" "}
              · {orphaned} orphan{orphaned === 1 ? "" : "s"}
            </span>
          )}
        </span>
      </button>
      {open && (
        <ol className="ml-2 border-l border-surface-800 pl-0.5">
          {nodes.map((n) => (
            <TaskRow key={n.task.number} node={n} depth={depth + 1} ctx={ctx} />
          ))}
        </ol>
      )}
    </li>
  );
}

/** Whether a session on the task or inside it needs his answer. */
function needsYou(node: TaskNode): boolean {
  return node.sessions.some((s) => s.signal === "answer") || node.parts.some(needsYou);
}

export function TimelinePane({
  sessions = NO_SESSIONS,
  openSessionId = null,
}: {
  sessions?: SessionResponse[];
  /** The session open in this browser; its task is marked `here`. */
  openSessionId?: string | null;
}) {
  const [chosen, setView] = useState<"tasks" | "replay">(() =>
    safeGetItem(VIEW_KEY) === "replay" ? "replay" : "tasks",
  );
  // Hidden while a full day's replay still stalls the server (docs/guides/web/dashboard.md, "Timeline pane").
  const view = REPLAY_SHOWN ? chosen : "tasks";
  const choose = (v: "tasks" | "replay") => {
    setView(v);
    safeSetItem(VIEW_KEY, v);
  };
  const [snapshot, setSnapshot] = useState<PlannerSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [shown, setShown] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const [full, setFull] = useState<ReadonlySet<number>>(() => new Set());
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const [marked, setMarked] = useState<Mark | null>(null);
  const reread = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!marked) return;
    const gone = setTimeout(() => setMarked(null), 10_000);
    return () => clearTimeout(gone);
  }, [marked]);
  const mark = async (task: number, status: MarkStatus, was: string, undo = false) => {
    const saved = await setPlannerTaskStatus(task, status);
    setMarked(undo && saved ? null : { task, status, was, saved });
    if (!saved) return;
    const set = <T extends { number: number; status: string }>(t: T): T => (t.number === task ? { ...t, status } : t);
    setSnapshot((s) => s && { ...s, tasks: s.tasks.map(set), linked: s.linked?.map(set) });
    await reread.current();
  };
  useEffect(() => {
    let disposed = false;
    let inflight = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (inflight || disposed) return;
      inflight = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 15_000);
      try {
        const value = await getPlannerTimeline(controller.signal);
        if (disposed) return;
        if (!value || !validPlannerSnapshot(value)) {
          setFailed(true);
          return;
        }
        setSnapshot(value);
        setFailed(false);
      } finally {
        clearTimeout(timeout);
        inflight = false;
      }
    };
    reread.current = refresh;
    void refresh();
    const poll = setInterval(() => {
      void refresh();
    }, 60_000);
    const clock = setInterval(() => setNow(new Date()), 15_000);
    const visible = () => {
      if (document.visibilityState === "visible") {
        setNow(new Date());
        void refresh();
      }
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(poll);
      clearInterval(clock);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const wall = snapshot ? wallNow(now, snapshot.timeZone) : null;
  const ownSeconds = useOwnSeconds(snapshot?.timeZone ?? null, wall?.slice(0, 10) ?? null);
  const tree = useMemo(
    () => (snapshot ? buildTaskTree(snapshot, sessions, { openSessionId, ownSeconds: ownSeconds ?? undefined }) : null),
    [snapshot, sessions, openSessionId, ownSeconds],
  );
  const taskTitles = useMemo(
    () => new Map((snapshot?.tasks ?? []).map((t) => [t.number, t.title] as const)),
    [snapshot],
  );
  const trees = snapshot && tree && wall ? timelineSections(tree, snapshot.tasks, wall) : null;
  const orphanSet = tree && wall ? orphans(tree, wall) : null;
  const sections = trees?.sections ?? null;
  const ctx: RowContext | null =
    snapshot && tree && wall
      ? {
          now: wall,
          timeZone: snapshot.timeZone,
          open: trees!.open,
          orphans: orphanSet!,
          unfolded,
          toggleFold: (key) =>
            setUnfolded((was) => {
              const next = new Set(was);
              if (!next.delete(key)) next.add(key);
              return next;
            }),
          shown,
          toggle: (task, show) => setShown((was) => new Map(was).set(task, show)),
          full,
          toggleFull: (task) =>
            setFull((was) => {
              const next = new Set(was);
              if (!next.delete(task)) next.add(task);
              return next;
            }),
          mark: snapshot.canMark ? (task, status, was) => void mark(task, status, was) : null,
        }
      : null;
  return (
    <div data-testid="planner-timeline" className="flex-1 min-h-0 overflow-y-auto bg-surface-900 text-left px-1 py-3">
      {!snapshot ? (
        <p className="text-xs text-text-secondary px-2" role="status">
          {failed ? "Timeline unavailable" : "Loading timeline..."}
        </p>
      ) : (
        <>
          {REPLAY_SHOWN && (
            <div role="tablist" aria-label="Timeline view" className="flex gap-3 px-2 mb-2">
              {(["tasks", "replay"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={view === v}
                  className={`border-b py-0.5 text-xs font-medium capitalize transition-colors duration-200 ease-out cursor-pointer ${view === v ? "border-brand-400 text-text-primary" : "border-transparent text-text-dim hover:text-text-secondary"}`}
                  onClick={() => choose(v)}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
          {view === "replay" ? (
            <ReplaySection timeZone={snapshot.timeZone} taskTitles={taskTitles} />
          ) : (
            <>
              <div className="text-[10px] text-text-dim break-words px-2">{snapshot.timeZone}</div>
              <div
                data-testid="timeline-now"
                className="mt-2 px-2 flex items-center gap-2 text-xs text-brand-400 font-medium"
              >
                <span className="h-2 w-2 rounded-full bg-brand-400 shrink-0" aria-hidden />
                <span>Now {wall!.slice(11, 16)}</span>
                <span className="text-text-dim font-normal">{wall!.slice(0, 10)}</span>
                <span className="flex-1 border-t border-brand-400/40" aria-hidden />
              </div>
              {trees?.place && (
                <p data-testid="timeline-place" className="mt-1 px-2 text-[11px] leading-4 text-text-dim">
                  {trees.place.task.title} · until {trees.place.task.dueDate!.slice(11, 16)}
                </p>
              )}
              {marked && (
                <p
                  role="status"
                  data-testid="timeline-mark"
                  className={`sticky top-0 z-10 mt-2 flex items-center gap-2 bg-surface-900 px-2 py-1 text-xs ${marked.saved ? "text-text-secondary" : "text-status-error"}`}
                >
                  <span>
                    #{marked.task}{" "}
                    {marked.saved ? (marked.status === "open" ? "open again" : marked.status) : "not saved"}
                  </span>
                  {marked.saved && (
                    <button
                      type="button"
                      className="cursor-pointer text-brand-400 hover:underline"
                      onClick={() =>
                        void mark(
                          marked.task,
                          marked.was === "done" || marked.was === "missed" ? marked.was : "open",
                          marked.status,
                          true,
                        )
                      }
                    >
                      Undo
                    </button>
                  )}
                </p>
              )}
              {failed && (
                <p role="status" className="text-xs text-status-warning mt-2 px-2">
                  Stale, updated{" "}
                  {new Date(snapshot.fetchedAt).toLocaleTimeString([], {
                    timeZone: snapshot.timeZone,
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  })}
                </p>
              )}
              {snapshot.truncated && (
                <p role="status" className="text-xs text-status-warning mt-2 px-2">
                  Schedule incomplete
                </p>
              )}
              {sections?.map((section) => (
                <section key={section.key} aria-label={section.label} className="mt-4">
                  <h3 className="text-[11px] font-medium text-text-dim mb-1 ml-2">{section.label}</h3>
                  <ol>
                    {section.nodes.map((node) => (
                      <TaskRow key={node.task.number} node={node} depth={0} ctx={ctx!} />
                    ))}
                  </ol>
                </section>
              ))}
              {sections?.length === 0 && <p className="mt-4 text-xs text-text-secondary">No scheduled work</p>}
            </>
          )}
        </>
      )}
    </div>
  );
}

export function TimelinePreview({ node, details }: { node: TaskNode; details?: string[] }) {
  const { task } = node;
  const hasParts = node.parts.length > 0;
  const ring = (
    <TaskRing percent={node.percent} done={node.done} running={node.working > 0} needsYou={needsYou(node)} />
  );
  const description = descriptionRest(task.description);
  return (
    <TaskCardBody
      number={task.number}
      title={task.title}
      ring={ring}
      progress={`${node.percent}% done${hasParts ? ` · ${node.partsDone} of ${node.parts.length} parts` : ""}`}
      doneWhen={task.doneWhen ? doneSentence(task.doneWhen) : null}
      lines={
        details ??
        [windowLabel(task.startDate, task.dueDate), task.responsible ?? "", node.main?.title ?? ""].filter(Boolean)
      }
      more={description}
    />
  );
}
