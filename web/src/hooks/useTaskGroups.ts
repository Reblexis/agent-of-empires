import { useEffect, useMemo, useState } from "react";
import type { SessionResponse, Workspace } from "../lib/types";
import { getActivityReplay, getPlannerTimeline } from "../lib/api";
import { plannerTaskMap, wallNow, type PlannerSnapshot } from "../lib/plannerTimeline";
import { dayBounds } from "../lib/replay";
import { buildTaskTree, taskClock, type TaskTree } from "../lib/taskTree";
import { buildTaskGroups, type SidebarGroup } from "../lib/sidebarGroups";
import type { PluginSortContext, SidebarSortMode } from "../lib/sidebarSort";
import type { TaskInfo } from "../lib/sessionTask";
import { useIdleDecayWindowMs } from "../lib/idleDecay";
import { useCollapsedKeys } from "./useCollapsedKeys";

const TITLES_REFRESH_MS = 60_000;
const REPLAY_REFRESH_MS = 120_000;
const NOW_TICK_MS = 20_000;

interface PlannerTasks {
  tasks: ReadonlyMap<number, TaskInfo>;
  snapshot: PlannerSnapshot | null;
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
  const [titles, setTitles] = useState<PlannerTasks>(() => ({ tasks: new Map(), snapshot: null, timeZone: null }));
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      const snapshot = await getPlannerTimeline().catch(() => null);
      if (!live || !snapshot?.tasks) return;
      setTitles({ timeZone: snapshot.timeZone ?? null, tasks: plannerTaskMap(snapshot), snapshot });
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

/** Today's touched seconds per session id, from the activity replay; null until it answers. */
export function useOwnSeconds(timeZone: string | null, day: string | null): ReadonlyMap<string, number> | null {
  const [own, setOwn] = useState<ReadonlyMap<string, number> | null>(null);
  useEffect(() => {
    if (!timeZone || !day) return;
    let live = true;
    const load = async () => {
      const { from, to } = dayBounds(day, timeZone);
      const replay = await getActivityReplay(from, to).catch(() => null);
      if (live && replay?.totals) setOwn(new Map(replay.totals.map((t) => [t.session, t.seconds])));
    };
    void load();
    const timer = setInterval(() => void load(), REPLAY_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [timeZone, day]);
  return own;
}

/**
 * The task tree of docs/guides/session-tasks.md, "The task tree", from the planner and today's replay, and the
 * planner's tasks with its percent, own time and clock time filled in. The sidebar and the Timeline both read it.
 */
export function usePlannerTree(
  sessions: readonly SessionResponse[],
  openSessionId?: string | null,
): { tree: TaskTree | null; tasks: ReadonlyMap<number, TaskInfo>; timeZone: string | null; now: string | null } {
  const { tasks: plain, snapshot, timeZone } = usePlannerTasks(true);
  const now = useWallMinute(timeZone);
  const ownSeconds = useOwnSeconds(timeZone, now?.slice(0, 10) ?? null);
  return useMemo(() => {
    if (!snapshot) return { tree: null, tasks: plain, timeZone, now };
    const tree = buildTaskTree(snapshot, sessions, { ownSeconds: ownSeconds ?? undefined, openSessionId });
    const tasks = new Map(plain);
    for (const [number, node] of tree.byNumber) {
      const info = tasks.get(number);
      if (!info) continue;
      const clock = now && timeZone ? taskClock(node.task, now, timeZone) : null;
      const timeIn = clock?.minutesIn ?? null;
      tasks.set(number, {
        ...info,
        progress: node.percent,
        ownMinutes: node.ownSeconds == null ? null : Math.round(node.ownSeconds / 60),
        timeIn,
        windowMinutes: timeIn != null && clock?.minutesLeft != null ? timeIn + clock.minutesLeft : null,
      });
    }
    return { tree, tasks, timeZone, now };
  }, [snapshot, plain, sessions, ownSeconds, openSessionId, now, timeZone]);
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
  const sessions = useMemo(() => workspaces.flatMap((w) => w.sessions), [workspaces]);
  const { tasks: taskTitles, now } = usePlannerTree(sessions);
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
