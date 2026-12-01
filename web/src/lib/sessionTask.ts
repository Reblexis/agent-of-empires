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
  /** The planner lists it as neither open nor missed: it is known only to place cards, and holds nothing. */
  closed?: boolean;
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
