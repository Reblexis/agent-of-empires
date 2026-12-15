import { useLayoutEffect, useEffect, useState, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CommandPalette } from "./command-palette/CommandPalette";
import { useLocation, useInRouterContext } from "react-router-dom";
import { CalendarDays, ChevronRight } from "lucide-react";
import { restoreTaskFocus, useHoverCard } from "../hooks/useHoverCard";
import { getPlannerTimeline } from "../lib/api";
import { validPlannerSnapshot, wallNow, type PlannerSnapshot } from "../lib/plannerTimeline";
import { requestOpenSession, type TaskVisit } from "../lib/sessionRoute";
import { sessionTask, timelineDetails, windowLabel } from "../lib/sessionTask";
import {
  blockWorkLabel,
  buildTaskTree,
  taskOwners,
  isBlock,
  rowFacts,
  type TaskNode,
  type TreeTask,
} from "../lib/taskTree";
import type { SessionResponse } from "../lib/types";
import { TaskRing, WindowBar } from "./TaskRowParts";
import { TimelinePreview, TimelineRing } from "./TimelinePreview";
import { UtilityPane } from "./UtilityPane";

type Props = { session: SessionResponse | null; sessions: SessionResponse[]; readOnly: boolean };
const section = "border-t border-surface-700 py-3";
const heading = "flex items-center gap-2 font-semibold text-sm mb-2";
const references = (text: string) => [...new Set(Array.from(text.matchAll(/#([1-9]\d{0,8})\b/g), (m) => Number(m[1])))];

type LinkRow = { facts?: ReturnType<typeof rowFacts>; highlight: boolean; markable?: boolean; timeline?: boolean };

export function TaskLink({
  number,
  node,
  open,
  row,
  children,
}: {
  number: number;
  node?: TaskNode;
  open: (anchor: HTMLAnchorElement, owner?: string) => void;
  row?: LinkRow;
  children?: ReactNode;
}) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const facts = row?.facts;
  const hover = useHoverCard(
    node ? () => <TimelinePreview node={node} details={facts && timelineDetails(node, facts)} /> : null,
    anchor,
  );
  const timing = row?.timeline && facts?.on ? null : (facts?.timeLeft ?? facts?.soon);
  return (
    <>
      <a
        ref={anchor}
        href={"#task-" + number}
        aria-label={row?.timeline ? node?.task.title : undefined}
        {...hover.handlers}
        onFocus={(event) => {
          if (!("restoring" in event.currentTarget.dataset) && event.currentTarget.matches(":focus-visible"))
            hover.focus();
        }}
        onBlur={hover.leave}
        onClick={(e) => {
          e.preventDefault();
          hover.dismiss();
          const owners = taskOwners(node);
          open(e.currentTarget, owners.length === 1 ? owners[0]!.id : undefined);
        }}
        className={
          row
            ? "flex min-h-11 items-center gap-2.5 rounded-lg border border-surface-700 bg-surface-800/60 px-3 py-2.5 transition-colors duration-200 hover:bg-surface-700 focus-visible:outline-brand-400" +
              (row.highlight ? " border-l-[3px] border-l-brand-400" : "") +
              (row.timeline ? "" : " mt-2")
            : "text-brand-400 hover:underline focus-visible:underline"
        }
      >
        {row ? (
          <>
            {node && !row.markable && <TimelineRing node={node} />}
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-semibold leading-5">{node?.task.title ?? "Task unavailable"}</span>
              <span
                className={
                  "mt-0.5 block font-mono text-xs " + (row.highlight ? "text-brand-400" : "text-text-secondary")
                }
              >
                <span className="text-brand-400">#{number}</span>
                {node && " · " + node.percent + "% · " + node.task.status}
                {timing && " · " + timing}
              </span>
            </span>
            <ChevronRight className="shrink-0 text-text-secondary" size={16} />
          </>
        ) : (
          (children ?? "#" + number)
        )}
      </a>
      {hover.card}
    </>
  );
}

function TaskSessions({ owners, select }: { owners: SessionResponse[]; select: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="min-h-8 cursor-pointer text-left text-brand-400 hover:underline"
        onClick={() => setOpen(true)}
      >
        {owners.length} sessions
      </button>
      {open &&
        createPortal(
          <div
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <CommandPalette
              open
              onClose={() => setOpen(false)}
              actions={owners.map((owner) => {
                let length = 8;
                while (
                  length < owner.id.length &&
                  owners.some((other) => other.id !== owner.id && other.id.startsWith(owner.id.slice(0, length)))
                )
                  length++;
                return {
                  id: owner.id,
                  group: "Sessions",
                  title: owner.id.slice(0, length) + " · " + owner.title,
                  status: owner.status,
                  statusCreatedAt: owner.created_at,
                  perform: () => select(owner.id),
                };
              })}
            />
          </div>,
          document.body,
        )}
    </>
  );
}

function taskText(task: TreeTask) {
  const raw = task.description?.trim() ?? "";
  const paragraphs = raw
    .replace(blockWorkLabel, "\n\n$&")
    .trim()
    .split(/\n\s*\n/);
  const description: string[] = [];
  const notes: string[] = [];
  paragraphs.forEach((text, i) => {
    if ((i === 0 && !blockWorkLabel.test(text)) || /^Done when\b/i.test(text)) description.push(text);
    else notes.push(text);
  });
  if (task.doneWhen && !/\bDone when\b/i.test(raw)) description.push("Done when: " + task.doneWhen);
  const work: number[] = [];
  const support: number[] = [];
  let list: number[] | undefined;
  const legacy = notes
    .join("\n\n")
    .split(/\r?\n/)
    .filter((line) => {
      const label = line
        .trim()
        .match(
          /^(work in (?:this )?block|independent work in context|main work|supporting work)[: \t]*((?:#[1-9]\d{0,8}[, .\t]*)*)$/i,
        );
      if (label) {
        const group = /^supporting work/i.test(label[1]!) ? support : work;
        group.push(...references(label[2]!));
        list = label[2] ? undefined : group;
        return false;
      }
      const item = list && line.match(/^\s*(?:[-*] )?#([1-9]\d{0,8})\b/);
      if (item && list) {
        list.push(Number(item[1]));
        return false;
      }
      list = undefined;
      return true;
    })
    .join("\n")
    .trim();
  return { description: description.join("\n\n"), notes: legacy, work, support };
}

function documentLinks(html: string) {
  // Template content stays inert. Only text and validated URLs cross into the dashboard.
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  content.querySelectorAll("style,script,title,noscript").forEach((el) => el.remove());
  const links = new Set<string>();
  for (const a of content.querySelectorAll("a[href]")) {
    try {
      const url = new URL(a.getAttribute("href")!);
      if (url.protocol === "https:" && !url.username && !url.password) links.add(url.href);
    } catch {
      /* Relative anchors stay in the document. */
    }
  }
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const tasks = new Set<number>();
  while (walker.nextNode()) {
    for (const n of references(walker.currentNode.textContent ?? "")) tasks.add(n);
  }
  return { links: [...links], tasks: [...tasks] };
}

function useDocumentLinks(html: string) {
  return useMemo(() => documentLinks(html), [html]);
}

function NoteDocument({ html, title, links }: { html: string; title: string; links: string[] }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const resize = (event: MessageEvent) => {
      const el = frame.current;
      if (!el || event.source !== el.contentWindow || !Number.isFinite(event.data?.noteHeight)) return;
      el.style.height = Math.min(1600, Math.max(32, event.data.noteHeight)) + "px";
    };
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, []);
  return (
    <>
      <iframe
        key={html}
        ref={frame}
        title={title}
        src="/assets/for-you.html#notes"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block h-64 w-full border-0"
        onLoad={(event) => event.currentTarget.contentWindow?.postMessage(html, "*")}
      />
      {links.map((url) => (
        <a
          key={url}
          className="block py-1 text-brand-400 hover:underline"
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          {url}
        </a>
      ))}
    </>
  );
}

function log(node: TaskNode) {
  const t = node.task;
  const entries: [string, string][] = [];
  const add = (date: string | null | undefined, label: string) => {
    if (date && Number.isFinite(Date.parse(date))) entries.push([date, label]);
  };
  for (const entry of t.notes?.entries ?? []) add(entry.at, entry.agent + " · " + entry.update + "\n" + entry.why);
  for (const change of t.changes ?? [])
    add(
      change.at,
      "Plan changed by " + (change.madeBy ?? "unknown") + " · " + change.what + (change.why ? "\n" + change.why : ""),
    );
  add(t.createdAt, "Task created");
  add(t.startedAt, "Started");
  if (t.progress != null) add(t.progressAt, "Progress reported at " + t.progress + "%");
  add(t.doneAt, "Marked done");
  for (const part of node.parts) add(part.task.createdAt, "Added required subtask #" + part.task.number);
  return entries.sort(([a], [b]) => Date.parse(b) - Date.parse(a));
}

export function TaskInfoPane(props: Props) {
  return useInRouterContext() ? <RoutedTaskInfo {...props} /> : <SessionTaskInfo {...props} />;
}

function RoutedTaskInfo(props: Props) {
  const { state } = useLocation();
  const trail = state?.taskTrail as TaskVisit[] | undefined;
  return (
    <SessionTaskInfo {...props} initialTrail={trail?.at(-1)?.sessionId === props.session?.id ? trail : undefined} />
  );
}

function SessionTaskInfo({ initialTrail, ...props }: Props & { initialTrail?: TaskVisit[] }) {
  const assigned = props.session && sessionTask(props.session, new Map(props.sessions.map((s) => [s.id, s])));
  const last = initialTrail?.at(-1);
  const restored = last && last.assignedTask === assigned ? initialTrail : undefined;
  const selected = assigned ?? restored?.at(-1)?.number;
  if (!selected) return <div className="p-4 text-left text-sm">No task assigned</div>;
  return (
    <TaskBrowser
      key={JSON.stringify([props.session?.id, assigned])}
      {...props}
      selected={selected}
      initialTrail={restored}
    />
  );
}

export function TaskBrowser({
  selected,
  onBack,
  initialTrail,
  ...props
}: Props & { selected: number; onBack?: () => void; initialTrail?: TaskVisit[] }) {
  const [trail, setTrail] = useState<TaskVisit[]>(() => {
    if (initialTrail?.length) return initialTrail;
    const sessionId = props.session?.id ?? null;
    const root = { number: selected, sessionId, assignedTask: selected };
    const initial = !onBack && Number(location.hash.match(/^#task-(\d+)$/)?.[1]);
    return initial && initial !== selected ? [root, { ...root, number: initial }] : [root];
  });
  const id = trail.at(-1)!.number;
  const back = trail.at(-2)?.number;
  const [snapshot, setSnapshot] = useState<PlannerSnapshot | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let pending: AbortController | null = null;
    const load = async () => {
      if (pending || document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      const value = await getPlannerTimeline(controller.signal, id).catch(() => null);
      clearTimeout(timeout);
      if (pending !== controller) return;
      pending = null;
      setNow(new Date());
      if (value && validPlannerSnapshot(value)) {
        setSnapshot(value);
        setFailed(false);
      } else setFailed(true);
    };
    void load();
    const timer = setInterval(load, 5000);
    window.addEventListener("online", load);
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      pending?.abort();
      pending = null;
      clearInterval(timer);
      window.removeEventListener("online", load);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [id]);
  const nodes = useMemo(
    () => buildTaskTree(snapshot ?? { tasks: [] }, props.sessions).byNumber,
    [snapshot, props.sessions],
  );
  const node = nodes.get(id);
  const owners = taskOwners(node);
  const pane = useRef<HTMLElement>(null);
  const restore = trail.at(-1)?.restore;
  const ready = !!node;
  useLayoutEffect(() => {
    const article = pane.current;
    if (!ready || !article || !restore) return;
    const links = article.querySelectorAll<HTMLAnchorElement>(`a[href="#task-${restore.child}"]`);
    article.scrollTop = restore.top;
    restoreTaskFocus(links[restore.occurrence]);
  }, [ready, restore]);
  const visit = (number: number, owner?: string, anchor?: HTMLAnchorElement) => {
    const at = trail.findIndex((v) => v.number === number);
    const sessionId = at >= 0 && number !== id ? trail[at]!.sessionId : (owner ?? props.session?.id ?? null);
    const byId = new Map(props.sessions.map((s) => [s.id, s]));
    const target = sessionId ? byId.get(sessionId) : undefined;
    const assignedTask = target ? sessionTask(target, byId) : null;
    const next = at < 0 ? [...trail, { number, sessionId, assignedTask }] : trail.slice(0, at + 1);
    if (number === id) next[at] = { ...trail[at]!, sessionId, assignedTask };
    if (at < 0 && anchor && pane.current) {
      const links = pane.current.querySelectorAll(`a[href="#task-${number}"]`);
      next[trail.length - 1] = {
        ...trail.at(-1)!,
        restore: { top: pane.current.scrollTop, child: number, occurrence: Array.from(links).indexOf(anchor) },
      };
    }
    if (number !== id) {
      setSnapshot(null);
      setFailed(false);
    }
    setTrail(next);
    if (
      sessionId &&
      (sessionId !== props.session?.id || sessionId !== trail.at(-1)?.sessionId) &&
      target &&
      !target.archived_at &&
      !target.trashed_at
    ) {
      requestOpenSession(sessionId, undefined, onBack ? [] : next);
    }
  };
  useEffect(() => {
    if (!back && !onBack) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing) return;
      const article = pane.current;
      if (!article || article.closest("[hidden], [inert]") || document.querySelector('[aria-modal="true"]')) return;
      if (event.target instanceof Element && event.target !== document.body && !article.contains(event.target)) return;
      event.preventDefault();
      if (back) visit(back);
      else onBack?.();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });
  const zone = snapshot?.timeZone ?? "UTC";
  const wall = wallNow(now, zone);
  const link = (number: number, children?: ReactNode, row?: LinkRow) => (
    <TaskLink
      key={number}
      number={number}
      row={row}
      node={nodes.get(number)}
      open={(anchor, owner) => visit(number, owner, anchor)}
    >
      {children}
    </TaskLink>
  );
  const marked = (text: string) =>
    text
      .split(/(#[1-9]\d{0,8}\b)/g)
      .map((part, i) => (i % 2 ? <span key={i}>{link(Number(part.slice(1)))}</span> : part));
  const t = node?.task;
  const block = !!t && isBlock(t);
  const clock = block && node ? rowFacts(node, wall, zone, node.depth === 0) : null;
  const { description, notes, work, support } = t ? taskText(t) : { description: "", notes: "", work: [], support: [] };
  const html = t?.notes?.html ?? "";
  const details = t?.notes?.details ?? "";
  const mainLinks = useDocumentLinks(html);
  const extraLinks = useDocumentLinks(details);
  const context = work.length ? [] : [...references(notes), ...references(description)];
  const numbers = [...new Set([...work, ...support, ...mainLinks.tasks, ...context])].filter(
    (n) => n !== id && !node?.parts.some((part) => part.task.number === n),
  );
  const unfinishedFirst = (a: number, b: number) => Number(!!nodes.get(a)?.done) - Number(!!nodes.get(b)?.done);
  const intended = block
    ? numbers.filter((n) => (work.length ? work.includes(n) : !support.includes(n))).sort(unfinishedFirst)
    : [];
  const supporting = numbers.filter((n) => support.includes(n) && !intended.includes(n)).sort(unfinishedFirst);
  const otherLinks = numbers.filter((n) => !intended.includes(n) && !supporting.includes(n));
  const pending = intended.filter((n) => nodes.has(n) && !nodes.get(n)?.done).length;
  const row = (n: number) => {
    const highlight = block && intended.includes(n) && nodes.get(n)?.done === false;
    const other = nodes.get(n);
    const facts = other && rowFacts(other, wall, zone, other.depth === 0);
    return (
      <div key={n} className="relative">
        {link(n, undefined, { facts, highlight })}
      </div>
    );
  };
  const events = node ? log(node) : [];
  const mentioned = [...nodes.values()].filter(
    ({ task }) =>
      task.number !== id &&
      !numbers.includes(task.number) &&
      task.description?.includes("#" + id) &&
      isBlock(task) &&
      references(task.description).includes(id),
  );
  return (
    <article
      key={id}
      ref={pane}
      data-testid="task-info"
      className="flex-1 overflow-y-auto min-h-0 text-left px-4 py-4 text-sm bg-surface-900 text-text-primary [overflow-wrap:anywhere]"
    >
      <header className="relative pb-3">
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-text-secondary">
          {!back && onBack && (
            <button
              type="button"
              className="min-h-8 text-brand-400 cursor-pointer hover:underline"
              aria-label="Back to Timeline"
              onClick={onBack}
            >
              ← Back
            </button>
          )}
          {back && link(back, "← #" + back)}
          {link(id)}
          {t?.type && <span className="capitalize">· {t.type}</span>}
          {t?.responsible && <span>· {t.responsible}</span>}
          {owners.length > 1 && <TaskSessions owners={owners} select={(owner) => visit(id, owner)} />}
        </div>
        {failed && snapshot && (
          <p role="status" className="text-xs text-brand-400">
            Stale task data · Retrying
          </p>
        )}
        {t && node ? (
          <>
            <h1 className="font-semibold text-xl leading-6 my-2">{marked(t.title)}</h1>
            {description && <p className="whitespace-pre-wrap mb-2">{marked(description)}</p>}
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              {(!block || node.done || t.progress != null) && (
                <TaskRing percent={node.percent} done={node.done} running={node.working > 0} needsYou={false} />
              )}
              <span className="capitalize">
                {t.status}
                {t.progress != null && " · " + t.progress + "%"}
              </span>
              {t.dueDate && (
                <span className="inline-flex items-center gap-1">
                  <CalendarDays size={14} />
                  {block && t.startDate?.includes("T") && t.dueDate.includes("T")
                    ? windowLabel(t.startDate, t.dueDate)
                    : "Due " + (t.dueDate.length >= 10 ? windowLabel(null, t.dueDate) : t.dueDate)}
                </span>
              )}
            </div>
            {clock?.timeLeft && <WindowBar share={clock.share ?? 0} left={clock.timeLeft} />}
          </>
        ) : (
          <p>{failed || snapshot ? "Task details unavailable." : "Loading…"}</p>
        )}
      </header>
      {t && node && (
        <section className={section + " relative"}>
          <h2 className={heading}>Task notes</h2>
          {!!intended.length && (
            <>
              <h3 className="flex flex-wrap items-baseline justify-between gap-1 text-[13px] font-semibold">
                {work.length ? "Main work" : "Intended tasks"}
                {pending > 0 && (
                  <span className="text-xs font-mono font-normal text-brand-400">{pending} unfinished</span>
                )}
              </h3>
              {intended.map(row)}
            </>
          )}
          {html && (
            <div className={block ? "my-3" : ""}>
              <NoteDocument html={html} title="Task notes" links={mainLinks.links} />
            </div>
          )}
          {!!supporting.length && (
            <>
              <h3 className="mt-3 text-[13px] font-semibold">Supporting work</h3>
              {supporting.map(row)}
            </>
          )}
          {!!otherLinks.length && block && <h3 className="mt-3 text-[13px] font-semibold">Other links</h3>}
          {otherLinks.map(row)}
          {notes && <p className="mt-2 whitespace-pre-wrap">{marked(notes)}</p>}
          {!html && !notes && !numbers.length && !node.parts.length && !mentioned.length && (
            <p className="text-xs text-text-secondary">No notes yet.</p>
          )}
          {!!node.parts.length && (
            <>
              <h3 className="mt-3 font-semibold">
                Required subtasks · {node.partsDone} of {node.parts.length} done
              </h3>
              {node.parts.map((p) => row(p.task.number))}
            </>
          )}
          {!!mentioned.length && (
            <>
              <h3 className="mt-3 font-semibold">Mentioned in</h3>
              {mentioned.map((n) => row(n.task.number))}
            </>
          )}
          {details && (
            <details>
              <summary className="flex min-h-11 items-center cursor-pointer gap-1 text-text-secondary">
                <ChevronRight size={14} className="transition-transform duration-200 in-open:rotate-90" />
                Supporting details
              </summary>
              <NoteDocument title="Supporting details" html={details} links={extraLinks.links} />
              {extraLinks.tasks.filter((n) => n !== id && !numbers.includes(n)).map(row)}
            </details>
          )}
        </section>
      )}
      <section className="relative border-y border-surface-700">
        <UtilityPane {...props} viewedTask={id} link={link} />
      </section>
      {t && node && (
        <section className="py-3">
          <h2 className={heading}>Task log</h2>
          {events.length === 0 && "No entries yet."}
          {events.map(([date, label], i) => (
            <div key={date + i} className="relative grid grid-cols-[7rem_1fr] gap-2 text-[13px] py-1.5">
              <time dateTime={date} className="text-text-secondary font-mono text-[11px]">
                {new Date(date).toLocaleString("en-GB", {
                  timeZone: zone,
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
              <span className="whitespace-pre-wrap">{marked(label)}</span>
            </div>
          ))}
        </section>
      )}
    </article>
  );
}
