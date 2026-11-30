import type { SessionResponse } from "./types";

/** A session's task: its own, else its parent's (docs/guides/session-tasks.md). `byId` holds every listed session. */
export function sessionTask(
  s: Pick<SessionResponse, "task" | "parent_session_id">,
  byId: ReadonlyMap<string, Pick<SessionResponse, "task">>,
): number | null {
  if (s.task != null) return s.task;
  const parent = s.parent_session_id ? byId.get(s.parent_session_id) : undefined;
  return parent?.task ?? null;
}

/** What the planner timeline knows of a task. */
export interface TaskInfo {
  title: string;
  /** Percent done, when the planner has one. */
  progress: number | null;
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
