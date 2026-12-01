import { bound } from "./plannerTimeline";
import type { TaskInfo } from "./sessionTask";

/** Where a task stands against the clock (docs/guides/session-tasks.md, "Only the task that is on now asks"). */
export interface TaskSlot {
  kind: "now" | "upcoming" | "overdue" | "later";
  /** What its card says: `now`, `at 15:30`, `2 Dec 15:30`, `overdue`, `later`. */
  label: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A session in a card with one of these slots waits with its ask. */
export const slotHolds = (slot: TaskSlot | undefined): boolean => slot != null && slot.kind !== "now";

/**
 * The slot of every task that carries one; a task without is on and unmarked. `now` is the wall clock in the
 * planner's zone, `YYYY-MM-DDTHH:MM:SS`; `listed` are the tasks with a session of their own.
 */
export function taskSlots(
  tasks: ReadonlyMap<number, TaskInfo>,
  now: string,
  listed?: ReadonlySet<number>,
): Map<number, TaskSlot> {
  const own = new Map<number, "now" | "upcoming" | "overdue" | "flexible">();
  const starts = new Map<number, string>();
  for (const [number, t] of tasks) {
    if (t.closed) continue;
    const start = bound(t.startDate, false);
    const due = bound(t.dueDate, true);
    const timed = !!t.startDate?.includes("T") || !!t.dueDate?.includes("T");
    if (start) starts.set(number, start);
    if (timed && t.startedOn != null && t.startedOn === now.slice(0, 10)) own.set(number, "now");
    else if (due && due < now) own.set(number, "overdue");
    else if (!timed) own.set(number, "flexible");
    else if (start && start > now) own.set(number, "upcoming");
    else own.set(number, "now");
  }

  // A task on now takes the tasks it is part of and the tasks inside it with it. One with no session anywhere
  // among them (a meal, a workday) is no card, and holds nothing.
  const inside = new Map<number, number[]>();
  for (const [number, t] of tasks)
    if (t.parent != null && t.parent !== number) inside.set(t.parent, [...(inside.get(t.parent) ?? []), number]);
  const family = (number: number): Set<number> => {
    const all = new Set<number>();
    for (let at: number | null | undefined = number; at != null && !all.has(at); at = tasks.get(at)?.parent)
      all.add(at);
    const down = [...(inside.get(number) ?? [])];
    while (down.length > 0) {
      const at = down.pop()!;
      if (all.has(at)) continue;
      all.add(at);
      down.push(...(inside.get(at) ?? []));
    }
    return all;
  };
  const on = new Set<number>();
  for (const [number, kind] of own) {
    if (kind !== "now") continue;
    const all = family(number);
    if (!listed || [...all].some((n) => listed.has(n))) for (const n of all) on.add(n);
  }

  const slots = new Map<number, TaskSlot>();
  for (const [number, kind] of own) {
    if (kind === "now") slots.set(number, { kind: "now", label: "now" });
    else if (kind === "upcoming") {
      const start = starts.get(number)!;
      const time = start.slice(11, 16);
      const label =
        start.slice(0, 10) === now.slice(0, 10)
          ? `at ${time}`
          : `${Number(start.slice(8, 10))} ${MONTHS[Number(start.slice(5, 7)) - 1]} ${time}`;
      slots.set(number, { kind: "upcoming", label });
    } else if (on.has(number)) continue;
    else if (kind === "overdue") slots.set(number, { kind: "overdue", label: "overdue" });
    else if (on.size > 0) slots.set(number, { kind: "later", label: "later" });
  }
  return slots;
}
