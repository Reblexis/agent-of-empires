import { useEffect, useMemo, useState } from "react";
import { getPlannerTimeline } from "../lib/api";
import { validPlannerSnapshot, wallNow, type PlannerSnapshot } from "../lib/plannerTimeline";
import { requestOpenSession } from "../lib/sessionRoute";
import { buildTaskTree, rowFacts, timelineSections, type TaskNode, type TaskTree } from "../lib/taskTree";
import type { SessionResponse } from "../lib/types";
import { ReplaySection } from "./ReplaySection";
import { useOwnSeconds } from "../hooks/useTaskGroups";

const NO_SESSIONS: SessionResponse[] = [];

interface RowContext {
  now: string;
  timeZone: string;
  tree: TaskTree;
  /** The toggles he has set; a task without one shows its parts only while it is on now. */
  shown: ReadonlyMap<number, boolean>;
  toggle: (task: number, show: boolean) => void;
}

/** One task of the tree; every depth draws this row (docs/guides/web-dashboard.md, "Planner timeline"). */
function TaskRow({ node, depth, ctx }: { node: TaskNode; depth: number; ctx: RowContext }) {
  const { task } = node;
  const facts = rowFacts(node, ctx.now, ctx.timeZone, ctx.tree, depth === 0);
  const hasParts = node.parts.length > 0;
  const open = hasParts && (ctx.shown.get(task.number) ?? facts.on);
  const running = node.sessions.some((s) => s.status === "Running");
  const titleTone = node.done ? "text-text-dim line-through" : "text-text-primary";
  const title = `text-[13px] leading-[18px] break-words flex-1 min-w-0 text-left ${titleTone} ${depth === 0 ? "font-semibold" : ""}`;
  const quietTime = facts.on
    ? null
    : (facts.soon ? null : [facts.timeIn, facts.timeLeft].filter(Boolean).join(" · ")) || null;
  return (
    <li data-testid={`timeline-task-${task.number}`}>
      <div className={`flex items-stretch rounded-md px-2 ${facts.on ? "bg-brand-400/10" : ""}`}>
        {Array.from({ length: depth }, (_, i) => (
          <span key={i} aria-hidden className="w-4 shrink-0 border-l border-surface-700 ml-[7px] -mr-[7px]" />
        ))}
        {hasParts ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} the subtasks of #${task.number}`}
            className="w-[18px] min-h-11 md:min-h-8 shrink-0 flex items-center justify-center text-text-secondary cursor-pointer"
            onClick={() => ctx.toggle(task.number, !open)}
          >
            <svg
              aria-hidden
              width="10"
              height="10"
              viewBox="0 0 10 10"
              className={`transition-transform ${open ? "rotate-90" : ""}`}
            >
              <path d="M3 1.5 7 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        ) : (
          <span className="w-[18px] shrink-0" />
        )}
        <span aria-hidden className="w-4 h-11 md:h-8 shrink-0 flex items-center justify-center">
          {node.done ? (
            <svg width="12" height="12" viewBox="0 0 12 12" className="text-text-dim">
              <path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          ) : (
            <span
              className={`h-2 w-2 rounded-full ${
                running
                  ? "bg-status-running"
                  : node.sessions.length > 0
                    ? "bg-text-dim"
                    : "border-[1.5px] border-text-dim"
              }`}
            />
          )}
        </span>
        <div className="flex-1 min-w-0 pl-1 py-[11px] md:py-[7px]">
          <div className="flex items-start gap-2.5">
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
            {node.percent != null && !node.done && (
              <span className="shrink-0 font-mono text-xs leading-[18px] text-text-primary">{node.percent}%</span>
            )}
          </div>
          {facts.on && (
            <div className="mt-1.5 flex items-baseline justify-between gap-3 font-mono text-[15px] font-medium leading-5">
              <span className="text-text-primary">{facts.timeIn}</span>
              <span className="text-brand-400">{facts.timeLeft}</span>
            </div>
          )}
          <div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-[11.5px] leading-4 text-text-dim">
            <span>
              {facts.crumb != null && `#${facts.crumb} › `}#{task.number}
            </span>
            {quietTime && <span className="text-text-secondary font-medium">{quietTime}</span>}
            {facts.working && <span className="text-status-running">{facts.working}</span>}
            {node.here && <span className="text-brand-400">here</span>}
            {facts.meta.length > 0 && <span>{facts.meta.join(" · ")}</span>}
            {facts.soon && <span>{facts.soon}</span>}
          </div>
          {facts.share != null && (
            <div
              role="img"
              aria-label={[facts.timeIn, facts.timeLeft].filter(Boolean).join(", ")}
              className="mt-1.5 h-1 rounded-sm bg-surface-700 overflow-hidden"
            >
              <div
                className={`h-full rounded-sm ${facts.on ? "bg-brand-400" : "bg-text-dim"}`}
                style={{ width: `${Math.round(facts.share * 1000) / 10}%` }}
              />
            </div>
          )}
        </div>
      </div>
      {open && (
        <ol>
          {node.parts.map((part) => (
            <TaskRow key={part.task.number} node={part} depth={depth + 1} ctx={ctx} />
          ))}
        </ol>
      )}
    </li>
  );
}

export function TimelinePane({
  sessions = NO_SESSIONS,
  openSessionId = null,
}: {
  sessions?: SessionResponse[];
  /** The session open in this browser; its task is marked `here`. */
  openSessionId?: string | null;
}) {
  const [snapshot, setSnapshot] = useState<PlannerSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [shown, setShown] = useState<ReadonlyMap<number, boolean>>(() => new Map());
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
  const sections = snapshot && tree && wall ? timelineSections(tree, snapshot.tasks, wall) : null;
  const ctx: RowContext | null =
    snapshot && tree && wall
      ? {
          now: wall,
          timeZone: snapshot.timeZone,
          tree,
          shown,
          toggle: (task, show) => setShown((was) => new Map(was).set(task, show)),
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
          <ReplaySection timeZone={snapshot.timeZone} taskTitles={taskTitles} />
        </>
      )}
    </div>
  );
}
