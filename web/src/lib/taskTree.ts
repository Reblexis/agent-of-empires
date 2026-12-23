import { bound, plannerGroups, taskSessions, wallNow, type PlannerSnapshot, type PlannerTask } from "./plannerTimeline";
import type { SessionResponse } from "./types";

/** A task as the snapshot carries it; one from `linked` may have any status. */
export type TreeTask = Omit<PlannerTask, "status"> & { status: string };

export const blockWorkLabel =
  /\b(?:work in (?:this )?block|independent work in context|main work|supporting work)\s*(?=:|#)/i;

export function isBlock(task: TreeTask) {
  return /^block\b/i.test(task.title) || blockWorkLabel.test(task.description ?? "");
}

/** One task of the tree (docs/guides/session-tasks.md, "The task tree"). Every level is the same node. */
export interface TaskNode {
  task: TreeTask;
  /** 0 for a root. */
  depth: number;
  parts: TaskNode[];
  done: boolean;
  /** 0 to 100: done 100, else the planner's, else an ordinary task’s mean across its parts, else 0. */
  percent: number;
  /** Its parts that are done, one level down. */
  partsDone: number;
  /** Its own live sessions, a parent before its subsessions. */
  sessions: SessionResponse[];
  /** The session its name opens: its oldest session with no parent on the same task. */
  main: SessionResponse | null;
  /** Running sessions on it and on the tasks inside it. */
  working: number;
  /** The open session is on this task itself. */
  here: boolean;
  /** The open session is on it or on a task inside it. */
  hereInside: boolean;
  /** His own time on it and inside it, in seconds; null when nothing is known. */
  ownSeconds: number | null;
  /** Where he is, not what he does (docs/guides/web-dashboard.md, "Planner timeline"): never the task on now. */
  place: boolean;
}

export interface TaskTree {
  roots: TaskNode[];
  byNumber: Map<number, TaskNode>;
}

export function taskOwners(node?: TaskNode) {
  const sessions = node?.sessions ?? [];
  const ids = new Set(sessions.map((s) => s.id));
  return sessions.filter((s) => !s.parent_session_id || !ids.has(s.parent_session_id));
}

/**
 * The one tree the sidebar and the Timeline draw. `ownSeconds` is today's touched time per session id, from the
 * activity replay; without it only the planner's own-time figures are known.
 */
export function buildTaskTree(
  snapshot: Pick<PlannerSnapshot, "tasks" | "linked">,
  sessions: readonly SessionResponse[],
  opts: { ownSeconds?: ReadonlyMap<string, number>; openSessionId?: string | null } = {},
): TaskTree {
  const tasks = new Map<number, TreeTask>();
  for (const task of [...snapshot.tasks, ...(snapshot.linked ?? [])])
    if (!tasks.has(task.number)) tasks.set(task.number, task);

  // A parent the snapshot lacks, or a chain of parents that comes back around, leaves a root.
  const parentOf = (task: TreeTask): number | null => {
    const parent = task.parent ?? null;
    if (parent == null || !tasks.has(parent)) return null;
    const seen = new Set<number>([task.number]);
    for (let up: number | null = parent; up != null && tasks.has(up); up = tasks.get(up)!.parent ?? null) {
      if (seen.has(up)) return null;
      seen.add(up);
    }
    return parent;
  };
  const inside = new Map<number, TreeTask[]>();
  const rootTasks: TreeTask[] = [];
  for (const task of tasks.values()) {
    const parent = parentOf(task);
    if (parent == null) rootTasks.push(task);
    else inside.set(parent, [...(inside.get(parent) ?? []), task]);
  }

  // Timed windows, to tell a place: an untyped task without parts around another task's window.
  const timed = (t: TreeTask) =>
    t.startDate?.includes("T") && t.dueDate?.includes("T")
      ? ([bound(t.startDate, false)!, bound(t.dueDate, true)!] as const)
      : null;
  const windows = [...tasks.values()].flatMap((t) => {
    const w = timed(t);
    return w ? [{ number: t.number, start: w[0], due: w[1] }] : [];
  });
  const isPlace = (task: TreeTask, parts: number): boolean => {
    const own = timed(task);
    if (!own || task.type || parts > 0) return false;
    return windows.some((w) => w.number !== task.number && own[0] < w.start && w.due < own[1]);
  };

  const byNumber = new Map<number, TaskNode>();
  const node = (task: TreeTask, depth: number): TaskNode => {
    const parts = (inside.get(task.number) ?? []).sort((a, b) => a.number - b.number).map((p) => node(p, depth + 1));
    const own = taskSessions(task as PlannerTask, sessions);
    const ids = new Set(own.map((s) => s.id));
    const main =
      own
        .filter((s) => !s.parent_session_id || !ids.has(s.parent_session_id))
        .sort((a, b) => a.created_at.localeCompare(b.created_at))[0] ?? null;
    const done = task.status === "done";
    const percent = done
      ? 100
      : task.progress != null
        ? task.progress
        : parts.length > 0 && !isBlock(task)
          ? Math.round(parts.reduce((sum, p) => sum + p.percent, 0) / parts.length)
          : 0;
    const here = opts.openSessionId != null && ids.has(opts.openSessionId);
    const touched = opts.ownSeconds;
    const ownSeconds =
      task.ownMinutes != null
        ? Math.round(task.ownMinutes * 60)
        : touched
          ? own.reduce((sum, s) => sum + (touched.get(s.id) ?? 0), 0) +
            parts.reduce((sum, p) => sum + (p.ownSeconds ?? 0), 0)
          : null;
    const made: TaskNode = {
      task,
      depth,
      parts,
      done,
      percent,
      partsDone: parts.filter((p) => p.done).length,
      sessions: own,
      main,
      working: own.filter((s) => s.status === "Running").length + parts.reduce((sum, p) => sum + p.working, 0),
      here,
      hereInside: here || parts.some((p) => p.hereInside),
      ownSeconds,
      place: isPlace(task, parts.length),
    };
    byNumber.set(task.number, made);
    return made;
  };
  const roots = rootTasks.sort((a, b) => a.number - b.number).map((task) => node(task, 0));
  return { roots, byNumber };
}

/** Wall-clock minutes from `from` to `to`, both `YYYY-MM-DDTHH:MM:SS` in one zone. */
const wallMinutes = (from: string, to: string): number => (Date.parse(`${to}Z`) - Date.parse(`${from}Z`)) / 60_000;

export interface TaskClock {
  /** Minutes since it began, once it has; null before, when done, or without a timed start. */
  minutesIn: number | null;
  /** Minutes to the end of its timed window, 0 once over; null without one or when done. */
  minutesLeft: number | null;
  /** How much of its window is gone, 0 to 1; null unless both ends are timed and it has begun. */
  share: number | null;
}

/** Time in and time left of an open task; `now` is the wall clock in `timeZone`. */
export function taskClock(task: TreeTask, now: string, timeZone: string): TaskClock {
  const none: TaskClock = { minutesIn: null, minutesLeft: null, share: null };
  if (task.status === "done") return none;
  const start = task.startDate?.includes("T") ? bound(task.startDate, false) : null;
  const due = task.dueDate?.includes("T") ? bound(task.dueDate, true) : null;
  let began = start;
  if (task.startedAt) {
    const at = new Date(task.startedAt);
    if (Number.isFinite(at.getTime())) began = wallNow(at, timeZone);
  }
  const minutesIn = began && began <= now ? Math.round(wallMinutes(began, now)) : null;
  // A due to the minute ends at that minute; a coarser one ends with its interval, a second after `bound`'s last.
  const toMinute = /T\d\d:\d\d/.test(task.dueDate ?? "");
  const toEnd = (from: string) =>
    toMinute ? wallMinutes(from, bound(task.dueDate, false)!) : wallMinutes(from, due!) + 1 / 60;
  const minutesLeft = due ? Math.max(0, Math.round(toEnd(now))) : null;
  const share =
    start && due && start <= now ? Math.min(1, Math.max(0, wallMinutes(start, now) / Math.max(1, toEnd(start)))) : null;
  return { minutesIn, minutesLeft, share };
}

/** `30m`, `1h 00m`, `3h 15m`. */
export function formatMinutes(total: number): string {
  const whole = Math.max(0, Math.round(total));
  const hours = Math.floor(whole / 60);
  return hours === 0 ? `${whole}m` : `${hours}h ${String(whole % 60).padStart(2, "0")}m`;
}

export type TimelineSectionKey = "next" | "other";

export interface TimelineSection {
  key: TimelineSectionKey;
  label: string;
  /** The topmost tasks of the section, each once in the pane. */
  nodes: TaskNode[];
}

export interface TimelineTrees {
  sections: TimelineSection[];
  /** The tasks open at first: the task on now and every task above it. */
  open: ReadonlySet<number>;
  /** The place whose window holds the time, drawn as a line under now and not as a row. */
  place: TaskNode | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whether he works on the task himself (docs/guides/session-tasks.md, "Type"). */
export function isController(task: TreeTask): boolean {
  if (task.type === "controller") return true;
  if (task.type === "worker") return false;
  // Untyped: a block or a slot, a timed window of at most a day, is his.
  if (!task.startDate?.includes("T") && !task.dueDate?.includes("T")) return false;
  const due = bound(task.dueDate, true);
  if (!due) return false;
  const start = bound(task.startDate, false);
  return !start || Date.parse(`${due}Z`) - Date.parse(`${start}Z`) <= DAY_MS;
}

/** The task on now: an open controller task whose timed window holds the time. */
export function isOnNow(task: TreeTask, now: string): boolean {
  if (task.status !== "open" || !isController(task)) return false;
  if (!task.startDate?.includes("T") && !task.dueDate?.includes("T")) return false;
  const start = bound(task.startDate, false);
  const due = bound(task.dueDate, true);
  return (!start || start <= now) && (!due || now <= due);
}

/**
 * The orphans (docs/guides/session-tasks.md, "Orphan"): open workers no session works on, with no controller task
 * above them whose window ends now or later.
 */
export function orphans(tree: TaskTree, now: string): ReadonlySet<number> {
  const found = new Set<number>();
  for (const node of tree.byNumber.values()) {
    const { task } = node;
    if (task.type !== "worker" || !["open", "unmarked", "changed"].includes(task.status)) continue;
    if (node.sessions.length > 0) continue;
    const seen = new Set<number>([task.number]);
    let live = false;
    for (let up = tree.byNumber.get(task.parent ?? -1); up && !seen.has(up.task.number);) {
      seen.add(up.task.number);
      const due = bound(up.task.dueDate, true);
      if (isController(up.task) && due && due >= now) {
        live = true;
        break;
      }
      up = up.task.parent != null ? tree.byNumber.get(up.task.parent) : undefined;
    }
    if (!live) found.add(task.number);
  }
  return found;
}

const startOf = (task: TreeTask): string => bound(task.startDate, false) ?? bound(task.dueDate, true) ?? "9999";

/** A task's parts in his order of attention (docs/guides/web-dashboard.md, "Planner timeline"). */
export interface OrderedParts {
  /** The part holding the task on now, then controller parts still to come or running, by start. */
  lead: TaskNode[];
  /** Worker parts, drawn as one folded row. */
  workers: TaskNode[];
  /** Controller parts whose window has ended and that are not done, drawn as one folded row. */
  ended: TaskNode[];
  /** Done parts, drawn as one folded row. */
  done: TaskNode[];
}

/** A controller task whose window has ended and that is not done: never among the planned. */
const hasEnded = (node: TaskNode, now: string): boolean => {
  const due = bound(node.task.dueDate, true);
  return !node.done && isController(node.task) && !!due && due < now;
};

const timedWindow = (task: TreeTask) =>
  task.startDate?.includes("T") && task.dueDate?.includes("T")
    ? { start: bound(task.startDate, false)!, due: bound(task.dueDate, true)! }
    : null;

/**
 * The open parts a task below the top gives up to the task above it: all of them once its window has ended, else
 * its timed parts whose window begins when its own has ended.
 */
function leaving(node: TaskNode, now: string): TaskNode[] {
  if (node.depth === 0) return [];
  const open = node.parts.filter((p) => !p.done);
  if (hasEnded(node, now)) return open;
  const own = timedWindow(node.task);
  if (!own) return [];
  return open.filter((p) => {
    const w = timedWindow(p.task);
    return !!w && w.start >= own.due;
  });
}

export function orderParts(node: TaskNode, now: string): OrderedParts {
  const left = leaving(node, now);
  const taken = (p: TaskNode): TaskNode[] => [p, ...leaving(p, now).flatMap(taken)];
  const open = node.parts.filter((p) => !p.done && !left.includes(p)).flatMap(taken);
  const ended = open.filter((p) => hasEnded(p, now));
  const live = open.filter((p) => !ended.includes(p));
  const holds = (p: TaskNode): boolean =>
    (!p.place && isOnNow(p.task, now)) || p.parts.some((q) => !leaving(p, now).includes(q) && holds(q));
  const on = live.filter(holds);
  const controllers = live
    .filter((p) => !on.includes(p) && isController(p.task))
    .sort((a, b) => startOf(a.task).localeCompare(startOf(b.task)));
  return {
    lead: [...on, ...controllers],
    workers: live.filter((p) => !on.includes(p) && !controllers.includes(p)),
    ended: ended.sort((a, b) => startOf(a.task).localeCompare(startOf(b.task))),
    done: node.parts.filter((p) => p.done),
  };
}

/** Timeline only: clocked controller tasks stand alone even under a folded ancestor. */
export function timelineSections(tree: TaskTree, tasks: PlannerTask[], now: string): TimelineTrees {
  const groups = plannerGroups(tasks, now);
  const scheduled = new Set(
    tasks
      .filter(
        (t) =>
          t.status === "open" &&
          !t.isTemplate &&
          t.type === "controller" &&
          t.parent != null &&
          (t.startDate?.includes("T") || t.dueDate?.includes("T")),
      )
      .map((t) => t.number),
  );
  // Keep the planner tree intact for ownership, progress and the sidebar.
  const row = (node: TaskNode, depth: number): TaskNode => ({
    ...node,
    depth,
    parts: node.parts.filter((p) => !scheduled.has(p.task.number)).map((p) => row(p, depth + 1)),
  });
  const open = new Set<number>();
  const chainOf = (number: number): number[] => {
    const chain = [number];
    while (!scheduled.has(number)) {
      const up = tree.byNumber.get(number)?.task.parent;
      if (up == null || !tree.byNumber.has(up) || chain.includes(up)) break;
      chain.push(up);
      number = up;
    }
    return chain;
  };
  const listed = [...groups.now, ...groups.upcoming, ...groups.flexible, ...groups.overdue].filter((t) =>
    tree.byNumber.has(t.number),
  );
  const here = listed
    .filter((t) => tree.byNumber.get(t.number)!.place && isOnNow(t, now))
    .sort((a, b) => startOf(b).localeCompare(startOf(a)));
  const known = listed.filter((t) => !here.includes(t));
  const onNow = known.filter((t) => isOnNow(t, now)).sort((a, b) => startOf(a).localeCompare(startOf(b)));
  for (const t of onNow) for (const n of chainOf(t.number)) open.add(n);
  const next = groups.upcoming
    .filter((t) => tree.byNumber.has(t.number) && isController(t))
    .sort((a, b) => startOf(a).localeCompare(startOf(b)));
  const drawn = new Set<number>();
  const tops = (list: PlannerTask[]): TaskNode[] =>
    list.flatMap((t) => {
      const top = chainOf(t.number).at(-1)!;
      if (drawn.has(top)) return [];
      drawn.add(top);
      const node = tree.byNumber.get(top)!;
      return [scheduled.size ? row(node, 0) : node];
    });
  const sections: TimelineSection[] = [
    { key: "next", label: "Now and next", nodes: tops([...onNow, ...next]) },
    { key: "other", label: "Other work", nodes: tops(known) },
  ];
  return {
    sections: sections.filter((sec) => sec.nodes.length > 0),
    open,
    place: here[0] ? tree.byNumber.get(here[0].number)! : null,
  };
}

/** What a Timeline row says under its title. */
export interface RowFacts {
  /** The task on now: an open controller task whose timed window holds the time. */
  on: boolean;
  timeIn: string | null;
  timeLeft: string | null;
  /** `in 1h 02m`, before its window. */
  soon: string | null;
  /** How much of its window is gone, 0 to 1, while the window holds the time. */
  share: number | null;
  /** `working`, or `3 working` on a task with parts. */
  working: string | null;
  /** Its window, state, parts done, own time and `no session`, as they apply. */
  meta: string[];
}

const hasSession = (node: TaskNode): boolean => node.sessions.length > 0 || node.parts.some(hasSession);

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** `14:45 to 16:15`, with the weekday on a point that is not today; "" unless a bound has a time of day. */
function shortWindow(task: TreeTask, now: string): string {
  const point = (p: string | null | undefined): string | null => {
    if (!p?.includes("T")) return null;
    const wall = bound(p, false)!;
    const time = wall.slice(11, 16);
    return wall.slice(0, 10) === now.slice(0, 10) ? time : `${WEEKDAYS[new Date(`${wall}Z`).getUTCDay()]} ${time}`;
  };
  const [start, due] = [point(task.startDate), point(task.dueDate)];
  if (start && due) return `${start} to ${due}`;
  return start ? `from ${start}` : due ? `until ${due}` : "";
}

export function rowFacts(node: TaskNode, now: string, timeZone: string, root: boolean): RowFacts {
  const { task } = node;
  const open = task.status === "open";
  const clock = taskClock(task, now, timeZone);
  const start = task.startDate?.includes("T") ? bound(task.startDate, false) : null;
  const begun = !start || start <= now;
  const left = open && begun && clock.minutesLeft != null && clock.minutesLeft > 0 ? clock.minutesLeft : null;
  const soon = open && start && start > now ? `in ${formatMinutes(wallMinutes(now, start))}` : null;
  const on = !node.place && isOnNow(task, now) && left != null;
  const window = shortWindow(task, now);

  const meta: string[] = [];
  if (window) meta.push(window);
  if (["missed", "changed", "unmarked"].includes(task.status)) meta.push(task.status);
  if (node.parts.length > 0) meta.push(`${node.partsDone} of ${node.parts.length} done`);
  if (node.ownSeconds != null && node.ownSeconds >= 30) meta.push(`you ${formatMinutes(node.ownSeconds / 60)}`);
  if (open && !root && !hasSession(node)) meta.push("no session");

  const running = node.sessions.some((s) => s.status === "Running");
  return {
    on,
    timeIn:
      open && start && clock.minutesIn != null && start.slice(0, 10) === now.slice(0, 10)
        ? `${formatMinutes(clock.minutesIn)} in`
        : null,
    timeLeft: left != null ? `${formatMinutes(left)} left` : null,
    soon,
    share: left != null && start && begun ? clock.share : null,
    working: running && node.parts.length === 0 ? "working" : node.working > 0 ? `${node.working} working` : null,
    meta,
  };
}
