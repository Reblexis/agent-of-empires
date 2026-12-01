import { useEffect, useMemo, useState } from "react";
import type { Workspace } from "../lib/types";
import { getPlannerTimeline } from "../lib/api";
import { buildTaskGroups, type SidebarGroup } from "../lib/sidebarGroups";
import type { PluginSortContext, SidebarSortMode } from "../lib/sidebarSort";
import type { TaskInfo } from "../lib/sessionTask";
import { useIdleDecayWindowMs } from "../lib/idleDecay";
import { useCollapsedKeys } from "./useCollapsedKeys";

const TITLES_REFRESH_MS = 5 * 60_000;

/** Task titles from the planner timeline, for the by-task headings; empty when the planner is not configured. */
export function useTaskTitles(enabled: boolean): ReadonlyMap<number, TaskInfo> {
  const [titles, setTitles] = useState<ReadonlyMap<number, TaskInfo>>(() => new Map());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      const snapshot = await getPlannerTimeline().catch(() => null);
      if (live && snapshot?.tasks)
        setTitles(
          new Map(
            snapshot.tasks.map((t) => [
              t.number,
              { title: t.title, progress: t.progress ?? null, parent: t.parent ?? null },
            ]),
          ),
        );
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
  const taskTitles = useTaskTitles(true);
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
      isCollapsed,
      areSubsessionsHidden,
    ],
  );

  return { groups, toggleGroupCollapsed: toggle, toggleSubsessions, taskTitles };
}
