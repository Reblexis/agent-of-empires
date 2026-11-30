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

/** `#1915 Make aoe mark ...`, or `#1915` alone when the planner does not know the task. */
export function taskLabel(task: number, titles: ReadonlyMap<number, string>): string {
  const title = titles.get(task);
  return title ? `#${task} ${title}` : `#${task}`;
}

/** `12` or `#12` is task 12, blank is none; anything else is not a task. */
export function parseTaskInput(raw: string): number | null | "invalid" {
  const text = raw.trim().replace(/^#/, "");
  if (text === "") return null;
  return /^\d{1,9}$/.test(text) && Number(text) > 0 ? Number(text) : "invalid";
}
