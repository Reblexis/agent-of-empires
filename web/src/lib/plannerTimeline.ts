import { sessionTask, type TaskInfo } from "./sessionTask";
import type { SessionResponse } from "./types";

export interface PlannerTask {
  notes?: {
    html: string;
    details: string;
    entries: { at: string; agent: string; update: string; why: string }[];
  };
  /** The planner's recorded changes to this task, newest first; only on the viewed task. */
  changes?: { at: string; what: string; why?: string | null; madeBy?: string | null }[];
  responsible?: string | null;
  createdAt?: string | null;
  progressAt?: string | null;
  doneAt?: string | null;
  id: string;
  number: number;
  title: string;
  startDate: string | null;
  dueDate: string | null;
  priority: number | null;
  status: "open" | "missed" | "done";
  isTemplate?: boolean;
  progress?: number | null;
  expectedMinutes?: number | null;
  expectedClockMinutes?: number | null;
  ownMinutes?: number | null;
  clockMinutes?: number | null;
  sessionRefs?: string[];
  description?: string | null;
  /** The task's done criteria: its description's `Done when:` paragraph. */
  doneWhen?: string | null;
  /** When the task was taken on, an ISO instant. */
  startedAt?: string | null;
  /** The number of the task this one is part of. */
  parent?: number | null;
  /** Whether he works on it himself (`controller`) or sessions do (`worker`). */
  type?: "controller" | "worker" | null;
}

export interface PlannerSnapshot {
  tasks: PlannerTask[];
  /** Tasks neither open nor missed that a listed session carries, and their parents, any status. */
  linked?: (Omit<PlannerTask, "status"> & { status: string })[];
  timeZone: string;
  fetchedAt: string;
  truncated: boolean;
  /** Whether the daemon can write a task's state to the planner. */
  canMark?: boolean;
}

/** Compare wall-clock strings in the planner's zone, including DST repeated hours. */
export function wallNow(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`;
}

// telarchy-tasks docs/tasks.md: precision is the interval, start is its beginning,
// due is its end. No timezone conversion of a partial date into an appointment.
export function bound(point: string | null | undefined, end: boolean): string | null {
  if (!point) return null;
  const [date, time] = point.split("T");
  const [year, month = end ? "12" : "01", day] = date!.split("-");
  const lastDay = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  const [hour = end ? "23" : "00", minute = end ? "59" : "00", second = end ? "59" : "00"] = (time ?? "").split(":");
  return `${year}-${month}-${day ?? (end ? String(lastDay) : "01")}T${hour || (end ? "23" : "00")}:${minute}:${second}`;
}

const validAmount = (n: unknown, max = Infinity) => n == null || (typeof n === "number" && n >= 0 && n <= max);

export function validPlannerSnapshot(value: PlannerSnapshot): boolean {
  try {
    wallNow(new Date(), value.timeZone);
    if (!Number.isFinite(Date.parse(value.fetchedAt)) || typeof value.truncated !== "boolean") return false;
    return (
      Array.isArray(value.tasks) &&
      value.tasks.every((t) => {
        const validPoint = (p: unknown) => {
          if (p == null) return true;
          if (typeof p !== "string" || !/^\d{4}(-\d{2}(-\d{2}(T\d{2}(:\d{2}(:\d{2})?)?)?)?)?$/.test(p)) return false;
          const lo = bound(p, false)!;
          const parsed = new Date(`${lo}Z`);
          return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === lo;
        };
        return (
          typeof t.id === "string" &&
          typeof t.title === "string" &&
          t.title.length > 0 &&
          Number.isInteger(t.number) &&
          t.number > 0 &&
          ["open", "missed", "done"].includes(t.status) &&
          validAmount(t.progress, 100) &&
          [t.expectedMinutes, t.expectedClockMinutes, t.ownMinutes, t.clockMinutes].every((m) => validAmount(m)) &&
          (t.sessionRefs ?? []).every((ref) => /^[0-9a-f]{8}([0-9a-f]{8})?$/.test(ref)) &&
          validPoint(t.startDate) &&
          validPoint(t.dueDate) &&
          (!t.startDate || !t.dueDate || bound(t.startDate, false)! <= bound(t.dueDate, true)!)
        );
      })
    );
  } catch {
    return false;
  }
}

export function plannerGroups(tasks: PlannerTask[], now: string) {
  const groups: Record<"now" | "upcoming" | "flexible" | "overdue", PlannerTask[]> = {
    now: [],
    upcoming: [],
    flexible: [],
    overdue: [],
  };
  for (const task of tasks) {
    if (task.status === "done" || task.isTemplate) continue;
    const start = bound(task.startDate, false);
    const due = bound(task.dueDate, true);
    if (due && due < now) groups.overdue.push(task);
    else if (!task.startDate?.includes("T") && !task.dueDate?.includes("T")) groups.flexible.push(task);
    else if (start && start > now) groups.upcoming.push(task);
    else groups.now.push(task);
  }
  const priority = (a: PlannerTask, b: PlannerTask) => (b.priority ?? 0) - (a.priority ?? 0);
  const deadline = (t: PlannerTask) => bound(t.dueDate, true) ?? bound(t.startDate, false) ?? "9999";
  groups.now.sort((a, b) => priority(a, b) || deadline(a).localeCompare(deadline(b)));
  groups.upcoming.sort(
    (a, b) => bound(a.startDate, false)!.localeCompare(bound(b.startDate, false)!) || priority(a, b),
  );
  groups.flexible.sort((a, b) => deadline(a).localeCompare(deadline(b)) || priority(a, b));
  groups.overdue.sort((a, b) => deadline(a).localeCompare(deadline(b)));
  return groups;
}

export function plannerWindow(task: PlannerTask): string {
  const format = (point: string) => point.replace("T", " ");
  if (!task.startDate && !task.dueDate) return "Anytime";
  if (!task.startDate) return `By ${format(task.dueDate!)}`;
  if (!task.dueDate) return `From ${format(task.startDate)}`;
  if (task.startDate === task.dueDate) return format(task.startDate);
  const due =
    task.startDate.slice(0, 10) === task.dueDate.slice(0, 10) && task.dueDate.includes("T")
      ? task.dueDate.split("T")[1]!
      : format(task.dueDate);
  return `${format(task.startDate)} to ${due}`;
}

/** A task's live sessions, parents before their subsessions. Contract: docs/guides/web-dashboard.md. */
export function taskSessions(task: PlannerTask, sessions: readonly SessionResponse[]): SessionResponse[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const live = sessions.filter((s) => !s.archived_at && !s.trashed_at);
  const own = live.filter((s) => sessionTask(s, byId) === task.number);
  if (own.length === 0) {
    const named = live.filter((s) => (task.sessionRefs ?? []).some((ref) => s.id.startsWith(ref)));
    return named.length === 1 && sessionTask(named[0]!, byId) === null ? named : [];
  }
  const ids = new Set(own.map((s) => s.id));
  const under = (s: SessionResponse) => !!s.parent_session_id && ids.has(s.parent_session_id);
  return own.filter((s) => !under(s)).flatMap((s) => [s, ...own.filter((c) => c.parent_session_id === s.id)]);
}

/** The tasks a snapshot knows, by number, for the by-task list; a linked task is `closed`. */
export function plannerTaskMap(
  snapshot: Pick<PlannerSnapshot, "tasks" | "linked" | "timeZone">,
): Map<number, TaskInfo> {
  const timeZone = snapshot.timeZone ?? null;
  const startedOn = (at: string | null | undefined) => {
    if (!at || !timeZone) return null;
    try {
      return wallNow(new Date(at), timeZone).slice(0, 10);
    } catch {
      return null;
    }
  };
  const tasks = new Map<number, TaskInfo>();
  const add = (t: Omit<PlannerTask, "status"> & { status: string }, closed: boolean) => {
    if (tasks.has(t.number)) return;
    tasks.set(t.number, {
      title: t.title,
      progress: t.progress ?? null,
      parent: t.parent ?? null,
      startDate: t.startDate,
      dueDate: t.dueDate,
      startedOn: startedOn(t.startedAt),
      doneWhen: t.doneWhen ?? null,
      description: t.description ?? null,
      ...(closed ? { closed } : {}),
      ...(t.status === "done" || t.status === "missed" ? { finished: true } : {}),
    });
  };
  for (const t of snapshot.tasks) add(t, false);
  for (const t of snapshot.linked ?? []) add(t, true);
  return tasks;
}
