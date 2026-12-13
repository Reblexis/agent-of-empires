import { useEffect, useState, useMemo, useRef, type ReactNode } from "react";
import { CalendarDays, ChevronRight, FileText, History, Link2, UserRound } from "lucide-react";
import { useHoverCard } from "../hooks/useHoverCard";
import { getPlannerTimeline } from "../lib/api";
import { validPlannerSnapshot, type PlannerSnapshot } from "../lib/plannerTimeline";
import { requestOpenSession } from "../lib/sessionRoute";
import { sessionTask, windowLabel } from "../lib/sessionTask";
import { buildTaskTree, type TaskNode, type TreeTask } from "../lib/taskTree";
import type { SessionResponse } from "../lib/types";
import { TaskRing } from "./TaskRowParts";
import { TimelinePreview } from "./TimelinePane";
import { UtilityPane } from "./UtilityPane";

type Props = { session: SessionResponse | null; sessions: SessionResponse[]; readOnly: boolean };
const section = "border-t border-surface-700 py-3";
const heading = "flex items-center gap-2 font-semibold text-sm mb-2";
const references = (text: string) => [...new Set(Array.from(text.matchAll(/#([1-9]\d{0,8})\b/g), (m) => Number(m[1])))];

function TaskLink({
  number,
  node,
  open,
  children,
}: {
  number: number;
  node?: TaskNode;
  open: () => void;
  children?: ReactNode;
}) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const hover = useHoverCard(node ? () => <TimelinePreview node={node} /> : null, anchor);
  return (
    <>
      <a
        ref={anchor}
        href={"#task-" + number}
        {...hover.handlers}
        onFocus={hover.focus}
        onBlur={hover.dismiss}
        onClick={(e) => {
          e.preventDefault();
          hover.dismiss();
          open();
        }}
        className="text-brand-400 hover:underline focus-visible:underline"
      >
        {children ?? "#" + number}
      </a>
      {hover.card}
    </>
  );
}

function taskText(task: TreeTask) {
  const raw = task.description?.trim() ?? "";
  const explicit = raw.match(/(?:^|\n)Done when:\s*([^]*?)(?=\n\s*\n|$)/i);
  const sentence = raw.match(/\bDone when\s+([^]*?[.!?])(?=\s|$)/i);
  const criteria = explicit?.[1] ?? task.doneWhen ?? sentence?.[1] ?? "";
  const notes = raw.replace(explicit?.[0] ?? sentence?.[0] ?? "", "").trim();
  const block = /^block\b/i.test(task.title) || /work in this block|independent work in context/i.test(notes);
  const context = notes.match(
    /(?:work in (?:this )?block|independent work in context)\s*:?\s*([^]*?)(?=\bRelated\b|\n\s*\n|$)/i,
  )?.[1];
  return {
    criteria,
    notes,
    block,
    work: block ? references(context ?? notes.split("\n\n")[0] ?? "") : [],
    related: references(notes.match(/\bRelated\s*:?\s*([^\n.]+)/i)?.[1] ?? ""),
    review: block ? notes.match(/Review at \d\d?:\d\d/i)?.[0] : null,
  };
}

function log(node: TaskNode) {
  const t = node.task;
  const entries: [string, string][] = [];
  const add = (date: string | null | undefined, label: string) => {
    if (date && Number.isFinite(Date.parse(date))) entries.push([date, label]);
  };
  add(t.createdAt, "Task created");
  add(t.startedAt, "Started");
  if (t.progress != null) add(t.progressAt, "Progress reported at " + t.progress + "%");
  add(t.doneAt, "Marked done");
  for (const part of node.parts) add(part.task.createdAt, "Added required subtask #" + part.task.number);
  return entries.sort(([a], [b]) => Date.parse(b) - Date.parse(a));
}

export function TaskInfoPane(props: Props) {
  const selected = props.session && sessionTask(props.session, new Map(props.sessions.map((s) => [s.id, s])));
  if (!selected) return <div className="p-4 text-left text-sm">No task assigned</div>;
  return <TaskBrowser key={selected} {...props} selected={selected} />;
}

function TaskBrowser({ selected, ...props }: Props & { selected: number }) {
  const [trail, setTrail] = useState<number[]>(() => {
    const initial = Number(location.hash.match(/^#task-(\d+)$/)?.[1]);
    return initial && initial !== selected ? [selected, initial] : [selected];
  });
  const id = trail.at(-1)!;
  const back = trail.at(-2);
  const [snapshot, setSnapshot] = useState<PlannerSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const value = await getPlannerTimeline(controller.signal, id);
      if (controller.signal.aborted) return;
      if (value && validPlannerSnapshot(value)) {
        setSnapshot(value);
        setFailed(false);
      } else setFailed(true);
    };
    void load();
    const timer = setInterval(() => void load(), 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [id]);
  const nodes = useMemo(
    () => buildTaskTree(snapshot ?? { tasks: [] }, props.sessions).byNumber,
    [snapshot, props.sessions],
  );
  const node = nodes.get(id);
  const link = (number: number, children?: ReactNode) => (
    <TaskLink
      key={number}
      number={number}
      node={nodes.get(number)}
      open={() => {
        if (id === number) return;
        const at = trail.indexOf(number);
        setTrail(at < 0 ? [...trail, number] : trail.slice(0, at + 1));
      }}
    >
      {children}
    </TaskLink>
  );
  const marked = (text: string) =>
    text
      .split(/(#[1-9]\d{0,8}\b)/g)
      .map((part, i) => (i % 2 ? <span key={i}>{link(Number(part.slice(1)))}</span> : part));
  const row = (n: number) => {
    const other = nodes.get(n);
    return (
      <div key={n} className="relative">
        {link(
          n,
          <span className="flex items-center gap-1.5 min-h-11 text-[13px] py-1">
            {other && (
              <TaskRing percent={other.percent} done={other.done} running={other.working > 0} needsYou={false} />
            )}
            <span className="font-mono text-[11px]">#{n}</span>
            <span className="flex-1">{other?.task.title}</span>
            <span className="capitalize text-text-secondary font-mono text-[11px]">{other?.task.status}</span>
            <ChevronRight size={14} />
          </span>,
        )}
      </div>
    );
  };
  const t = node?.task;
  const { criteria, notes, work, related, review, block } = t
    ? taskText(t)
    : { criteria: "", notes: "", work: [], related: [], review: null, block: false };
  const events = node ? log(node) : [];
  const mentioned = [...nodes.values()].filter(
    (n) => n.task.number !== id && n.task.description?.includes("#" + id) && taskText(n.task).work.includes(id),
  );
  return (
    <article
      key={id}
      data-testid="task-info"
      className="flex-1 overflow-y-auto min-h-0 text-left px-4 py-4 text-sm bg-surface-900 text-text-primary [overflow-wrap:anywhere]"
    >
      <header className="relative pb-3">
        <div className="flex items-center gap-2 text-xs font-mono text-text-secondary">
          {back && link(back, "← #" + back)}
          {link(id)}
          {t?.type && <span className="capitalize">· {t.type}</span>}
          {node?.main && id !== selected && (
            <button
              className="ml-auto cursor-pointer hover:underline"
              onClick={() => requestOpenSession(node.main!.id)}
            >
              Open session ↗
            </button>
          )}
        </div>
        {t && node ? (
          <>
            <h1 className="font-semibold text-xl leading-6 my-2">{marked(t.title)}</h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <TaskRing percent={node.percent} done={node.done} running={node.working > 0} needsYou={false} />
              <span className="capitalize">
                {t.status}
                {t.progress != null && " · " + t.progress + "%"}
              </span>
              {t.responsible && (
                <>
                  <UserRound size={14} />
                  {t.responsible}
                </>
              )}
              {t.dueDate && (
                <span className="inline-flex items-center gap-1">
                  <CalendarDays size={14} />
                  Due {t.dueDate.length >= 10 ? windowLabel(null, t.dueDate) : t.dueDate}
                </span>
              )}
            </div>
          </>
        ) : (
          <p>{failed || snapshot ? "Task details unavailable." : "Loading…"}</p>
        )}
      </header>
      {criteria && (
        <section className={section + " relative"}>
          <h2 className={heading}>
            Done when <span className="ml-auto font-mono text-xs font-normal text-text-secondary">{review}</span>
          </h2>
          <p className="whitespace-pre-wrap">{marked(criteria)}</p>
        </section>
      )}
      {!!work.length && (
        <section className={section}>
          <h2 className={heading}>
            <Link2 size={16} />
            Work in this block
          </h2>
          {work.map(row)}
          {related.length > 0 && <>Related{related.map(row)}</>}
        </section>
      )}
      {!!node?.parts.length && (
        <section className={section}>
          <h2 className={heading}>
            Required subtasks{" "}
            <span className="ml-auto text-xs font-normal">
              {node.partsDone} of {node.parts.length} done
            </span>
          </h2>
          {node.parts.map((p) => row(p.task.number))}
        </section>
      )}
      {t?.parent && !block && (
        <section className={section}>
          <h2 className={heading}>Required by</h2>
          {row(t.parent)}
        </section>
      )}
      {!!mentioned.length && (
        <section className={section}>
          <h2 className={heading}>Mentioned in</h2>
          {mentioned.map((n) => row(n.task.number))}
        </section>
      )}
      <section className="relative border-y border-surface-700">
        <UtilityPane {...props} viewedTask={id} link={link} />
      </section>
      {notes && (
        <details className="relative">
          <summary className="flex items-center gap-2 min-h-11 cursor-pointer">
            <FileText size={14} />
            Task notes
            <ChevronRight size={14} className="ml-auto" />
          </summary>
          <p className="whitespace-pre-wrap">{marked(notes)}</p>
        </details>
      )}
      <details>
        <summary className="flex items-center gap-2 min-h-11 cursor-pointer">
          <History size={14} />
          Task log
          <ChevronRight size={14} className="ml-auto" />
        </summary>
        {events.length === 0 && "No entries yet."}
        {events.map(([date, label]) => (
          <div key={date + label} className="relative flex gap-3 text-xs py-2">
            <time className="text-text-secondary font-mono">
              {new Date(date).toLocaleString("en-GB", {
                timeZone: snapshot?.timeZone,
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
            {marked(label)}
          </div>
        ))}
      </details>
    </article>
  );
}
