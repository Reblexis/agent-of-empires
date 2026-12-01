import { describe, expect, it } from "vitest";

import type { TaskInfo } from "./sessionTask";
import { taskSlots } from "./taskSlot";

// Viktor, 1 Dec 2026: "tasks/session blocks corresponding to them are highlighted as needing me even though theyre
// not supposed to be worked on right now because of hte current timeline specifying something else".
const NOW = "2026-12-01T14:00:00";
const task = (over: Partial<TaskInfo>): TaskInfo => ({ title: "t", progress: null, ...over });
const slots = (tasks: [number, Partial<TaskInfo>][], listed?: number[]) => {
  const got = taskSlots(new Map(tasks.map(([n, t]) => [n, task(t)])), NOW, listed && new Set(listed));
  return Object.fromEntries([...got].map(([n, s]) => [n, s.label]));
};

describe("only the task that is on now asks", () => {
  it("a timed window says whether its task is on now, coming up or overdue", () => {
    expect(
      slots([
        [1, { startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
        [2, { startDate: "2026-12-01T15:30", dueDate: "2026-12-01T17:00" }],
        [3, { startDate: "2026-12-02T09", dueDate: "2026-12-02T10" }],
        [4, { startDate: "2026-12-01T09:00", dueDate: "2026-12-01T10:00" }],
        // Ran over its slot, or began before it: started today and still open is on now.
        [5, { startDate: "2026-12-01T11:15", dueDate: "2026-12-01T12:45", startedOn: "2026-12-01" }],
        [6, { startDate: "2026-12-01T16:00", dueDate: "2026-12-01T17:00", startedOn: "2026-12-01" }],
        // Started on an earlier day, its slot long gone: overdue.
        [7, { startDate: "2026-11-30T09:00", dueDate: "2026-11-30T10:00", startedOn: "2026-11-30" }],
      ]),
    ).toEqual({ 1: "now", 2: "at 15:30", 3: "2 Dec 09:00", 4: "overdue", 5: "now", 6: "now", 7: "overdue" });
  });

  it("a task the planner lists as done or changed has no slot, so its sessions never wait", () => {
    expect(
      slots([
        [1, { startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
        [2, { startDate: "2026-12-01T09:00", dueDate: "2026-12-01T10:00", closed: true }],
        [3, { closed: true }],
      ]),
    ).toEqual({ 1: "now" });
  });

  it("a broad or undated task is later while another is on now, and on while none is", () => {
    const week = { startDate: "2026-11-30", dueDate: "2026-12-06" };
    expect(
      slots([
        [1, week],
        [2, {}],
        [3, { startDate: "2026-12-01T15:30" }],
      ]),
    ).toEqual({ 3: "at 15:30" });
    expect(
      slots([
        [1, week],
        [2, {}],
        [3, { startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
      ]),
    ).toEqual({ 1: "later", 2: "later", 3: "now" });
    // Started days ago, a week goal is not thereby on now.
    expect(
      slots([
        [1, { ...week, startedOn: "2026-12-01" }],
        [3, { startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
      ]),
    ).toEqual({ 1: "later", 3: "now" });
  });

  it("a task on now with no session on it or its family holds nothing", () => {
    const tasks: [number, Partial<TaskInfo>][] = [
      [1, { startDate: "2026-12-01T10:00", dueDate: "2026-12-01T18:30" }],
      [2, {}],
      [3, { startDate: "2026-11-30", dueDate: "2026-12-06" }],
      [4, { parent: 3, startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
    ];
    // A workday with no session: the undated task is on.
    expect(slots(tasks.slice(0, 2), [2])).toEqual({ 1: "now" });
    // A block whose week goal has the session holds the others.
    expect(slots(tasks, [2, 3])).toEqual({ 1: "now", 2: "later", 4: "now" });
  });

  it("the tasks a task on now is part of, and the tasks inside it, are on with it", () => {
    expect(
      slots([
        [1, { startDate: "2026-11-30", dueDate: "2026-12-06" }],
        [2, { parent: 1, startDate: "2026-12-01T13:00", dueDate: "2026-12-01T15:00" }],
        [3, { parent: 2 }],
        [4, { parent: 2, dueDate: "2026-11-30" }],
        [5, { parent: 1, startDate: "2026-12-01T16:00" }],
        [6, {}],
      ]),
    ).toEqual({ 2: "now", 5: "at 16:00", 6: "later" });
  });
});
