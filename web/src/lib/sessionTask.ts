import { formatMinutes as minutes, type TaskNode, type RowFacts } from "./taskTree";
import type { SessionResponse } from "./types";

type TaskLink = Pick<SessionResponse, "task" | "parent_session_id">;

/**
 * A session's task: its own, else its nearest ancestor's that has one (docs/guides/session-tasks.md). `byId` holds
 * every listed session; a broken or looping chain of parents ends the walk with no task.
 */
export function sessionTask(s: TaskLink, byId: ReadonlyMap<string, TaskLink>): number | null {
  const seen = new Set<TaskLink>();
  let at: TaskLink | undefined = s;
  while (at && !seen.has(at)) {
    if (at.task != null) return at.task;
    seen.add(at);
    at = at.parent_session_id ? byId.get(at.parent_session_id) : undefined;
  }
  return null;
}

/** What the planner timeline knows of a task. */
export interface TaskInfo {
  done?: boolean;
  type?: "controller" | "worker" | null;
  mainId?: string;
  title: string;
  /** Percent done, when the planner has one. */
  progress: number | null;
  /** The task this one is part of, when the planner names one. */
  parent?: number | null;
  /** The task's window, as the planner's time points. */
  startDate?: string | null;
  dueDate?: string | null;
  /** The day it was taken on, `YYYY-MM-DD` in the planner's zone. */
  startedOn?: string | null;
  /** The task's done criteria, and its whole description. */
  doneWhen?: string | null;
  description?: string | null;
  /** His own minutes on the task and the tasks inside it. */
  ownMinutes?: number | null;
  /** Clock minutes since the task's start, once its timed window has come. */
  timeIn?: number | null;
  /** The length of its timed window, in minutes. */
  windowMinutes?: number | null;
  /** The planner lists it as neither open nor missed: it is known only to place cards, and holds nothing. */
  closed?: boolean;
  /** Done or missed: drawn only while a visible session is on it. */
  finished?: boolean;
}

/** `#1915 Make aoe mark ...`, or `#1915` alone when the planner does not know the task. */
export function taskLabel(task: number, tasks: ReadonlyMap<number, TaskInfo>): string {
  const title = tasks.get(task)?.title;
  return title ? `#${task} ${title}` : `#${task}`;
}

/** A session title without the task number it starts with, which its card already shows. */
export function titleInCard(title: string, task: number | null): string {
  if (task == null) return title;
  const rest = title.trimStart();
  const lead = `#${task}`;
  if (!rest.startsWith(lead) || !/^\s/.test(rest.slice(lead.length))) return title;
  return rest.slice(lead.length).trimStart() || title;
}

/** `12` or `#12` is task 12, blank is none; anything else is not a task. */
export function parseTaskInput(raw: string): number | null | "invalid" {
  const text = raw.trim().replace(/^#/, "");
  if (text === "") return null;
  return /^\d{1,9}$/.test(text) && Number(text) > 0 ? Number(text) : "invalid";
}

/** `you 11m · 15m of 1h 30m`: his own time, then the clock time against the window, each when known. */
export function taskTimeLine(t: Pick<TaskInfo, "ownMinutes" | "timeIn" | "windowMinutes">): string {
  const parts: string[] = [];
  if (t.ownMinutes != null) parts.push(`you ${minutes(t.ownMinutes)}`);
  if (t.timeIn != null)
    parts.push(t.windowMinutes != null ? `${minutes(t.timeIn)} of ${minutes(t.windowMinutes)}` : minutes(t.timeIn));
  return parts.join(" · ");
}

/** `14:45 to 16:15`, `6 Dec 14:45 to 7 Dec 10:00`, `6 Dec to 8 Dec`, from the planner's time points. */
export function windowLabel(start?: string | null, due?: string | null): string {
  const day = (p: string) => {
    const d = new Date(`${p.slice(0, 10)}T12:00:00Z`);
    return `${d.getUTCDate()} ${d.toLocaleString("en", { month: "short", timeZone: "UTC" })}`;
  };
  const at = (p: string, withDay: boolean) =>
    p.includes("T") ? (withDay ? `${day(p)} ${p.slice(11, 16)}` : p.slice(11, 16)) : day(p);
  if (!start && !due) return "";
  if (!start || !due) return at((start ?? due)!, true);
  const sameDay = start.slice(0, 10) === due.slice(0, 10);
  if (sameDay && !start.includes("T") && !due.includes("T")) return day(start);
  return `${at(start, !sameDay)} to ${at(due, !sameDay)}`;
}

/** The description without its `Done when:` paragraph, which is shown first on its own. */
export function descriptionRest(description?: string | null): string {
  if (!description) return "";
  return description
    .split(/\n\s*\n/)
    .filter((p) => !p.trimStart().startsWith("Done when:"))
    .join("\n\n")
    .trim();
}

/** The length of a timed window in minutes, from the planner's wall-clock time points; null unless both have a time. */
export function windowMinutes(start?: string | null, due?: string | null): number | null {
  if (!start?.includes("T") || !due?.includes("T")) return null;
  const ms = Date.parse(`${due.slice(0, 16)}:00Z`) - Date.parse(`${start.slice(0, 16)}:00Z`);
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 60_000) : null;
}

/** The first sentence of a task's done criteria: what a row shows before `more` or hover. */
export function doneSentence(doneWhen: string): string {
  const end = /[.!?](?=\s|$)/.exec(doneWhen);
  return (end ? doneWhen.slice(0, end.index + 1) : doneWhen).trim();
}

export function timelineDetails(node: TaskNode, facts: RowFacts) {
  const { task } = node;
  return [
    windowLabel(task.startDate, task.dueDate),
    [
      `${node.percent}% done`,
      node.ownSeconds != null && node.ownSeconds >= 30 ? `you ${minutes(node.ownSeconds / 60)}` : "",
      [facts.timeIn, facts.timeLeft].filter(Boolean).join(" · "),
    ]
      .filter(Boolean)
      .join(" · "),
    node.main ? `Main session: ${node.main.title}` : "",
  ].filter(Boolean);
}
