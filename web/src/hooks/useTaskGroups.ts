import { useEffect, useMemo, useState } from "react";
import type { Workspace } from "../lib/types";
import { getPlannerTimeline } from "../lib/api";
import { wallNow } from "../lib/plannerTimeline";
import { buildTaskGroups, type SidebarGroup } from "../lib/sidebarGroups";
import type { PluginSortContext, SidebarSortMode } from "../lib/sidebarSort";
import type { TaskInfo } from "../lib/sessionTask";
import { useIdleDecayWindowMs } from "../lib/idleDecay";
import { useCollapsedKeys } from "./useCollapsedKeys";

const TITLES_REFRESH_MS = 60_000;
const NOW_TICK_MS = 20_000;

interface PlannerTasks {
  tasks: ReadonlyMap<number, TaskInfo>;
  /** The planner's IANA zone; null until it has answered. */
  timeZone: string | null;
}

const wallIn = (at: Date, timeZone: string | null): string | null => {
  try {
    return timeZone ? wallNow(at, timeZone) : null;
  } catch {
    return null;
  }
};

/** The wall clock in `timeZone` to the minute, ticking; null without a zone. */
function useWallMinute(timeZone: string | null): string | null {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => {
    void tick;
    const wall = wallIn(new Date(), timeZone);
    return wall ? `${wall.slice(0, 16)}:00` : null;
  }, [timeZone, tick]);
}

/** Task titles from the planner timeline, for the by-task headings; empty when the planner is not configured. */
export function useTaskTitles(enabled: boolean): ReadonlyMap<number, TaskInfo> {
  return usePlannerTasks(enabled).tasks;
}

function usePlannerTasks(enabled: boolean): PlannerTasks {
  const [titles, setTitles] = useState<PlannerTasks>(() => ({ tasks: new Map(), timeZone: null }));
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      const snapshot = await getPlannerTimeline().catch(() => null);
      if (!live || !snapshot?.tasks) return;
      const timeZone = snapshot.timeZone ?? null;
      setTitles({
        timeZone,
        tasks: new Map(
          snapshot.tasks.map((t) => [
            t.number,
            {
              title: t.title,
              progress: t.progress ?? null,
              parent: t.parent ?? null,
              startDate: t.startDate,
              dueDate: t.dueDate,
              startedOn: t.startedAt ? (wallIn(new Date(t.startedAt), timeZone)?.slice(0, 10) ?? null) : null,
            },
          ]),
        ),
      });
    };
    void load();
    const timer = setInterval(() => void load(), TITLES_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [enabled]);
  return titles;
}

export function useTaskGroups(
  workspaces: Workspace[],
  sortMode: SidebarSortMode,
  enabled: boolean,
  pluginSort?: PluginSortContext,
  pluginAttention?: ReadonlySet<string>,
): {
  groups: SidebarGroup[];
  toggleGroupCollapsed: (groupId: string) => void;
  toggleSubsessions: (parentWorkspaceId: string) => void;
  taskTitles: ReadonlyMap<number, TaskInfo>;
} {
  const idleDecayWindowMs = useIdleDecayWindowMs();
  // Fetched on every axis: the open session's header shows its task too.
  const { tasks: taskTitles, timeZone } = usePlannerTasks(true);
  const now = useWallMinute(timeZone);
  const { isCollapsed, toggle } = useCollapsedKeys("aoe-task-collapsed-");
  const { isCollapsed: areSubsessionsHidden, toggle: toggleSubsessions } = useCollapsedKeys("aoe-subsessions-hidden-");

  const groups = useMemo(
    () =>
      enabled
        ? buildTaskGroups(workspaces, {
            idleDecayWindowMs,
            sortMode,
            pluginSort,
            pluginAttention,
            tasks: taskTitles,
            now,
            isCollapsed,
            areSubsessionsHidden,
          })
        : [],
    [
      enabled,
      workspaces,
      idleDecayWindowMs,
      sortMode,
      pluginSort,
      pluginAttention,
      taskTitles,
      now,
      isCollapsed,
      areSubsessionsHidden,
    ],
  );

  return { groups, toggleGroupCollapsed: toggle, toggleSubsessions, taskTitles };
}
