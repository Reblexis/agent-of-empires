import { bound } from "./plannerTimeline";
import { slotHolds, taskSlots, type TaskSlot } from "./taskSlot";
import type { RepoColor } from "./repoAppearance";
import type { ProjectInfo, RepoGroup, SessionResponse, Workspace, WorkspaceStatus } from "./types";
import { isSessionActive } from "./session";
import {
  compareWorkspacesByPluginSort,
  compareWorkspacesForComputedSortMode,
  type PluginSortContext,
  type SidebarSortMode,
  workspaceIsSunk,
} from "./sidebarSort";
import { MULTI_REPO_GROUP_ID, SCRATCH_GROUP_ID } from "../hooks/useRepoGroups";
import { sessionTask, taskLabel, type TaskInfo } from "./sessionTask";

// Bucket for sessions with no `group_path`; also a localStorage collapse key.
export const UNGROUPED_GROUP_ID = "__ungrouped__";

// Bucket for repos with no resolvable remote owner; also a localStorage collapse key.
export const NO_ORG_GROUP_ID = "__no_org__";

// Header affordances per axis, gated here instead of by `kind` checks while rendering.
export interface SidebarGroupCapabilities {
  appearance: boolean;
  reorder: boolean;
  create: "repo" | "generic";
}

// In the group axis `sessions` is a per-group slice, so use `workspace.id` for actions and `key` only for render/DnD identity.
export interface SidebarWorkspaceView {
  key: string;
  workspace: Workspace;
  /** By-task axis: this row is listed under another one. */
  isSubsession?: boolean;
  /** By-task axis: how many levels under its card's top the row sits; 0 is the top level. */
  depth?: number;
  /** By-task axis: the task's main session, drawn as the top of its card. */
  isMain?: boolean;
  role?: "Controller" | "Worker";
  /** By-task axis: how many subsession rows follow this parent. */
  subsessionCount?: number;
  /** By-task axis: the parent's subsessions are hidden. */
  subsessionsHidden?: boolean;
  /** By-task axis, hidden subsessions: the parent's sessions and theirs, for the row's dot. */
  subtree?: SessionResponse[];
}

export interface SidebarGroup {
  id: string;
  kind: "repo" | "sessionGroup" | "org";
  displayName: string;
  defaultDisplayName: string;
  alias: string | null;
  color: RepoColor | null;
  /** `owner@host` of the Repository's remote; repo and org groups only. */
  remoteOwnerKey: string | null;
  workspaces: SidebarWorkspaceView[];
  status: WorkspaceStatus;
  collapsed: boolean;
  capabilities: SidebarGroupCapabilities;
  repoPath?: string;
  /** Set when `kind === "sessionGroup"`. Empty string for Ungrouped. */
  groupPath?: string;
  /** Saved projects for this repo path, pinned or not. Repo axis only. */
  registeredProjects: ProjectInfo[];
  pinned: boolean;
  /** Pinned with no live workspace. */
  pinnedEmpty: boolean;
  /** By-task axis: the task this card is for; `number` null is the No task card. */
  task?: {
    number: number | null;
    title: string | null;
    progress: number | null;
    done?: boolean;
    open?: boolean;
    ownMinutes?: number | null;
    timeIn?: number | null;
    windowMinutes?: number | null;
    doneWhen?: string | null;
    description?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    /** The task whose card this one is drawn inside, when that card is in the list. */
    parent?: number | null;
    /** Where the task stands against the clock; none when it is on and unmarked. */
    slot?: TaskSlot;
  };
}

function isSyntheticRepoGroup(id: string): boolean {
  return id === MULTI_REPO_GROUP_ID || id === SCRATCH_GROUP_ID;
}

// Synthetic Multi-repo and Scratch buckets keep the wizard create action.
export function repoGroupToSidebarGroup(group: RepoGroup): SidebarGroup {
  const synthetic = isSyntheticRepoGroup(group.id);
  // A saved but unpinned project gets no marker and no sessionless header.
  const pinned = !synthetic && group.registeredProjects.some((p) => p.pinned);
  return {
    id: group.id,
    kind: "repo",
    displayName: group.displayName,
    defaultDisplayName: group.defaultDisplayName,
    alias: group.alias,
    color: group.color,
    remoteOwnerKey: group.remoteOwnerKey,
    workspaces: group.workspaces.map((workspace) => ({
      key: workspace.id,
      workspace,
    })),
    status: group.status,
    collapsed: group.collapsed,
    capabilities: {
      appearance: true,
      reorder: true,
      create: synthetic ? "generic" : "repo",
    },
    repoPath: group.repoPath,
    registeredProjects: synthetic ? [] : group.registeredProjects,
    pinned,
    pinnedEmpty: pinned && group.workspaces.length === 0,
  };
}

function normalizeGroupPath(path: string | null | undefined): string {
  const trimmed = (path ?? "").trim();
  if (trimmed === "") return "";
  // "feature" and "feature/" are the same group.
  return trimmed.replace(/^\/+|\/+$/g, "");
}

function groupDisplayName(path: string): string {
  if (path === "") return "Ungrouped";
  // Flat rendering shows the full path, since sibling groups can share a leaf name.
  return path.split("/").join(" / ");
}

// Split workspaces by per-session `group_path`; a workspace spanning groups appears once per group.
export function buildSessionGroups(
  workspaces: Workspace[],
  opts: {
    idleDecayWindowMs: number;
    // `manual` falls back to last activity on this axis.
    sortMode: SidebarSortMode;
    pluginSort?: PluginSortContext;
    pluginAttention?: ReadonlySet<string>;
    // `groupPath` is "" for Ungrouped, letting nested callers avoid the sentinel id.
    isCollapsed: (groupId: string, groupPath: string) => boolean;
  },
): SidebarGroup[] {
  const compareWorkspace = opts.pluginSort
    ? compareWorkspacesByPluginSort(opts.pluginSort)
    : compareWorkspacesForComputedSortMode(opts.sortMode, opts.pluginAttention);
  const byGroup = new Map<string, SidebarWorkspaceView[]>();
  const order: string[] = [];

  for (const ws of workspaces) {
    const sessionsByGroup = new Map<string, SessionResponse[]>();
    for (const session of ws.sessions) {
      const gp = normalizeGroupPath(session.group_path);
      const existing = sessionsByGroup.get(gp);
      if (existing) existing.push(session);
      else sessionsByGroup.set(gp, [session]);
    }

    for (const [gp, sessions] of sessionsByGroup) {
      const sliced: Workspace = {
        ...ws,
        sessions,
        status: sessions.some((s) => isSessionActive(s, opts.idleDecayWindowMs)) ? "active" : "idle",
      };
      const view: SidebarWorkspaceView = {
        key: `${gp}::${ws.id}`,
        workspace: sliced,
      };
      const bucket = byGroup.get(gp);
      if (bucket) {
        bucket.push(view);
      } else {
        byGroup.set(gp, [view]);
        order.push(gp);
      }
    }
  }

  const groups: SidebarGroup[] = [];
  for (const gp of order) {
    const views = byGroup.get(gp)!;
    views.sort((a, b) => compareWorkspace(a.workspace, b.workspace));
    const id = gp === "" ? UNGROUPED_GROUP_ID : gp;
    const hasActive = views.some((v) => v.workspace.status === "active");
    groups.push({
      id,
      kind: "sessionGroup",
      displayName: groupDisplayName(gp),
      defaultDisplayName: groupDisplayName(gp),
      alias: null,
      color: null,
      remoteOwnerKey: null,
      workspaces: views,
      status: hasActive ? "active" : "idle",
      collapsed: opts.isCollapsed(id, gp),
      capabilities: { appearance: false, reorder: false, create: "generic" },
      groupPath: gp,
      registeredProjects: [],
      pinned: false,
      pinnedEmpty: false,
    });
  }

  groups.sort((a, b) => {
    if (a.id === UNGROUPED_GROUP_ID) return 1;
    if (b.id === UNGROUPED_GROUP_ID) return -1;
    return a.displayName.localeCompare(b.displayName);
  });

  return groups;
}

// Bucket for sessions with no task; also a localStorage collapse key.
export const NO_TASK_GROUP_ID = "__no_task__";

const SIGNAL_RANK: Record<string, number> = { answer: 0, unset: 1, waiting: 2, info: 2, done: 4 };

/** How pressing a set of sessions is: [color rank, -priority], lower first. Running sits between information and done. */
function pressing(sessions: readonly SessionResponse[]): [number, number] {
  let best: [number, number] = [5, 0];
  for (const s of sessions) {
    if (s.archived_at != null || s.snoozed_until != null || s.trashed_at != null) continue;
    const running = s.status === "Running" || s.status === "Starting" || s.status === "Creating";
    const rank = s.signal ? (SIGNAL_RANK[s.signal] ?? 5) : running ? 3 : 5;
    const cand: [number, number] = [rank, -(s.priority ?? 0)];
    if (cand[0] < best[0] || (cand[0] === best[0] && cand[1] < best[1])) best = cand;
  }
  return best;
}

/**
 * The by-task axis (docs/guides/session-tasks.md): one group per task with a live session, "No task" last, groups
 * ordered by their most pressing session, and each subsession right after its parent.
 */
export function buildTaskGroups(
  workspaces: Workspace[],
  opts: {
    idleDecayWindowMs: number;
    sortMode: SidebarSortMode;
    pluginSort?: PluginSortContext;
    pluginAttention?: ReadonlySet<string>;
    tasks: ReadonlyMap<number, TaskInfo>;
    /** The wall clock in the planner's zone; without it no task is held. */
    now?: string | null;
    isCollapsed: (groupId: string) => boolean;
    areSubsessionsHidden: (parentWorkspaceId: string) => boolean;
  },
): SidebarGroup[] {
  const compareWorkspace = opts.pluginSort
    ? compareWorkspacesByPluginSort(opts.pluginSort)
    : compareWorkspacesForComputedSortMode(opts.sortMode, opts.pluginAttention);
  const byId = new Map<string, SessionResponse>();
  for (const ws of workspaces) for (const s of ws.sessions) byId.set(s.id, s);

  const withSession = new Set<number>();
  for (const s of byId.values()) {
    const task = sessionTask(s, byId);
    if (task != null && s.archived_at == null && s.trashed_at == null) withSession.add(task);
  }
  // Attention slots include started tasks after their deadline. Role assignments end with the actual window.
  const active = [...opts.tasks.values()].filter(
    (t) =>
      opts.now &&
      t.type === "controller" &&
      !t.finished &&
      !t.closed &&
      !t.done &&
      t.startDate?.includes("T") &&
      t.dueDate?.includes("T") &&
      bound(t.startDate, false)! <= opts.now &&
      opts.now <= bound(t.dueDate, true)!,
  );
  const contained = active.filter((t) =>
    active.every(
      (other) =>
        bound(t.startDate, false)! >= bound(other.startDate, false)! &&
        bound(t.dueDate, true)! <= bound(other.dueDate, true)!,
    ),
  );
  const controller = contained.length === 1 ? contained[0] : undefined;
  const slots = opts.now ? taskSlots(opts.tasks, opts.now, withSession) : new Map<number, TaskSlot>();
  // In a card that is not on now an answer waits, unless something is losing (priority 9 or 10).
  const held = (task: number | null, s: SessionResponse): SessionResponse =>
    task != null && slotHolds(slots.get(task)) && s.signal === "answer" && (s.priority ?? 0) < 9
      ? { ...s, signal: "waiting" }
      : s;

  const byTask = new Map<number | null, SidebarWorkspaceView[]>();
  for (const ws of workspaces) {
    const slices = new Map<number | null, SessionResponse[]>();
    for (const s of ws.sessions) {
      const task = sessionTask(s, byId);
      const slice = slices.get(task);
      if (slice) slice.push(held(task, s));
      else slices.set(task, [held(task, s)]);
    }
    for (const [task, sessions] of slices) {
      const sliced: Workspace = {
        ...ws,
        sessions,
        status: sessions.some((s) => isSessionActive(s, opts.idleDecayWindowMs)) ? "active" : "idle",
      };
      const view: SidebarWorkspaceView = { key: `task:${task ?? ""}::${ws.id}`, workspace: sliced };
      const bucket = byTask.get(task);
      if (bucket) bucket.push(view);
      else byTask.set(task, [view]);
    }
  }

  const card = (task: number | null, ordered: SidebarWorkspaceView[], active = false): SidebarGroup => {
    const id = task == null ? NO_TASK_GROUP_ID : `task:${task}`;
    const name = task == null ? "No task" : taskLabel(task, opts.tasks);
    const info = task == null ? undefined : opts.tasks.get(task);
    return {
      id,
      kind: "sessionGroup",
      displayName: name,
      defaultDisplayName: name,
      alias: null,
      color: null,
      remoteOwnerKey: null,
      workspaces: ordered,
      status: active ? "active" : "idle",
      collapsed: opts.isCollapsed(id),
      capabilities: { appearance: false, reorder: false, create: "generic" },
      registeredProjects: [],
      pinned: false,
      pinnedEmpty: false,
      task: {
        number: task,
        title: info?.title ?? null,
        progress: info?.progress ?? null,
        done: info?.done,
        open: !!info && !info.done && !info.finished && !info.closed,
        ownMinutes: info?.ownMinutes,
        timeIn: info?.timeIn,
        windowMinutes: info?.windowMinutes,
        doneWhen: info?.doneWhen,
        description: info?.description,
        startDate: info?.startDate,
        dueDate: info?.dueDate,
        slot: task == null ? undefined : slots.get(task),
      },
    };
  };
  // The task a task is part of, when the planner lists that one and the chain of parents is not a circle.
  // A done or missed task without a visible session is skipped: its parts go to the next drawn ancestor.
  const drawn = (n: number) => !opts.tasks.get(n)?.finished || withSession.has(n);
  const parentTask = (task: number): number | null => {
    const parent = opts.tasks.get(task)?.parent ?? null;
    if (parent == null || !opts.tasks.has(parent)) return null;
    const chain: number[] = [];
    const seen = new Set<number>([task]);
    for (let up: number | null = parent; up != null; up = opts.tasks.get(up)?.parent ?? null) {
      if (seen.has(up)) return null;
      seen.add(up);
      if (!opts.tasks.has(up)) break;
      chain.push(up);
    }
    return chain.find(drawn) ?? null;
  };

  // The sessions another listed session reports to, and the task of each card's owner when it is another task.
  const owning = new Set<string>();
  for (const s of byId.values())
    if (s.parent_session_id && s.parent_session_id !== s.id && byId.has(s.parent_session_id))
      owning.add(s.parent_session_id);
  const ownerTask = new Map<number, number>();

  const groups: SidebarGroup[] = [];
  for (const [task, views] of byTask) {
    // Inside a card the most pressing session comes first; the chosen sort mode orders equals.
    views.sort((a, b) => {
      const [ra, pa] = pressing(a.workspace.sessions);
      const [rb, pb] = pressing(b.workspace.sessions);
      return ra - rb || pa - pb || compareWorkspace(a.workspace, b.workspace);
    });
    // A view is a subsession when its first session's parent sits in another view of this group.
    const viewOf = new Map<string, SidebarWorkspaceView>();
    for (const v of views) for (const s of v.workspace.sessions) viewOf.set(s.id, v);
    const children = new Map<SidebarWorkspaceView, SidebarWorkspaceView[]>();
    const tops: SidebarWorkspaceView[] = [];
    for (const v of views) {
      const parentId = v.workspace.sessions[0]?.parent_session_id;
      const parent = parentId ? viewOf.get(parentId) : undefined;
      if (parent && parent !== v) children.set(parent, [...(children.get(parent) ?? []), v]);
      else tops.push(v);
    }
    // The task's main session is its oldest top session; the other top sessions are listed under it.
    const created = (v: SidebarWorkspaceView) => v.workspace.sessions[0]?.created_at ?? "";
    const main = task == null || tops.length === 0 ? null : tops.reduce((a, b) => (created(b) < created(a) ? b : a));
    const assignment = task == null ? undefined : opts.tasks.get(task);
    const lead = main?.workspace.sessions[0];
    const owner = lead?.parent_session_id ? byId.get(lead.parent_session_id) : undefined;
    const ownedBy = owner ? sessionTask(owner, byId) : null;
    if (task != null && ownedBy != null && ownedBy !== task) ownerTask.set(task, ownedBy);
    const controls =
      (assignment && assignment === controller) ||
      (!!lead && owning.has(lead.id) && (assignment?.type === "controller" || !owner));
    const role = controls ? "Controller" : owner || assignment?.type === "worker" ? "Worker" : undefined;
    const kidsOf = (v: SidebarWorkspaceView) =>
      v === main ? [...tops.filter((t) => t !== main), ...(children.get(v) ?? [])] : (children.get(v) ?? []);
    const ordered: SidebarWorkspaceView[] = [];
    const placed = new Set<SidebarWorkspaceView>();
    const descendants = (v: SidebarWorkspaceView, seen = new Set<SidebarWorkspaceView>()): SessionResponse[] => {
      if (seen.has(v)) return [];
      seen.add(v);
      return [...v.workspace.sessions, ...kidsOf(v).flatMap((k) => descendants(k, seen))];
    };
    // Hidden rows count as placed, so the loop fallback below does not bring them back.
    const markHidden = (kids: SidebarWorkspaceView[]) => {
      for (const kid of kids) {
        if (placed.has(kid)) continue;
        placed.add(kid);
        markHidden(kidsOf(kid));
      }
    };
    const place = (v: SidebarWorkspaceView, depth: number) => {
      if (placed.has(v)) return;
      placed.add(v);
      const kids = kidsOf(v);
      // The main session's toggle is its card's, so only the card's collapse hides what is under it.
      const hidden = kids.length > 0 && (v === main ? false : opts.areSubsessionsHidden(v.workspace.id));
      ordered.push({
        ...v,
        depth,
        isSubsession: depth > 0,
        isMain: v === main,
        role:
          v === main && assignment?.mainId === v.workspace.sessions[0]?.id && v.workspace.sessions.length === 1
            ? role
            : undefined,
        subsessionCount: kids.length || undefined,
        subsessionsHidden: kids.length ? hidden : undefined,
        subtree: hidden ? descendants(v) : undefined,
      });
      if (!hidden) for (const kid of kids) place(kid, depth + 1);
      else markHidden(kids);
    };
    if (main) place(main, 0);
    else for (const top of tops) place(top, 0);
    // A loop of parents has no top; list its members rather than lose them.
    for (const v of views) place(v, 0);
    groups.push(
      card(
        task,
        ordered,
        views.some((v) => v.workspace.status === "active"),
      ),
    );
  }

  // A card sits inside its owner's card, else inside the card of the task it is part of. An owner that closes a
  // circle is ignored.
  const up = (n: number, seen = new Set<number>()): number | null => {
    const owner = ownerTask.get(n);
    // Already inside its owner's card by the planner's parents: the planner's place is the finer one.
    seen.add(n);
    for (let at = parentTask(n); at != null && !seen.has(at); at = up(at, seen)) if (at === owner) return parentTask(n);
    return owner ?? parentTask(n);
  };
  const cardParent = (number: number): number | null => {
    const seen = new Set<number>([number]);
    for (let at = up(number); at != null; at = up(at)) {
      if (seen.has(at)) return ownerTask.has(number) ? parentTask(number) : null;
      seen.add(at);
    }
    return up(number);
  };
  // A task that is part of another sits inside that task's card, which is listed even without a session.
  const cards = new Map<number, SidebarGroup>();
  for (const g of groups) if (g.task?.number != null) cards.set(g.task.number, g);
  for (const number of [...cards.keys()]) {
    const seen = new Set<number>([number]);
    for (let at = cardParent(number); at != null && !seen.has(at); at = cardParent(at)) {
      seen.add(at);
      if (!cards.has(at)) cards.set(at, card(at, []));
    }
  }
  const inside = new Map<number, SidebarGroup[]>();
  const roots: SidebarGroup[] = groups.filter((g) => g.task?.number == null);
  for (const [number, g] of cards) {
    const parent = cardParent(number);
    if (parent == null) roots.push(g);
    else {
      g.task!.parent = parent;
      inside.set(parent, [...(inside.get(parent) ?? []), g]);
    }
  }

  const within = (g: SidebarGroup): SessionResponse[] => [
    ...(byTask.get(taskOfGroupId(g.id)) ?? []).flatMap((v) => v.workspace.sessions),
    ...(g.task?.number == null ? [] : (inside.get(g.task.number) ?? []).flatMap(within)),
  ];
  const holdsNow = (g: SidebarGroup): boolean =>
    g.task?.slot?.kind === "now" || (g.task?.number != null && (inside.get(g.task.number) ?? []).some(holdsNow));
  const byPressing = (list: SidebarGroup[]) => {
    const rank = new Map(list.map((g) => [g.id, pressing(within(g))] as const));
    return list.sort((a, b) => {
      if (a.id === NO_TASK_GROUP_ID) return 1;
      if (b.id === NO_TASK_GROUP_ID) return -1;
      // The card that is on now, or holds it, comes first.
      const on = Number(holdsNow(b)) - Number(holdsNow(a));
      if (on) return on;
      const [ra, pa] = rank.get(a.id)!;
      const [rb, pb] = rank.get(b.id)!;
      return ra - rb || pa - pb || taskOfGroupId(b.id)! - taskOfGroupId(a.id)!;
    });
  };
  const listed: SidebarGroup[] = [];
  const list = (g: SidebarGroup) => {
    listed.push(g);
    if (g.task?.number != null) byPressing(inside.get(g.task.number) ?? []).forEach(list);
  };
  byPressing(roots).forEach(list);
  return listed;
}

function taskOfGroupId(id: string): number | null {
  return id === NO_TASK_GROUP_ID ? null : Number(id.slice("task:".length));
}

export function sidebarGroupHasLiveWorkspace(group: SidebarGroup): boolean {
  return group.workspaces.some((v) => !workspaceIsSunk(v.workspace));
}

// A pinned-but-empty project still renders its header.
export function sidebarGroupShouldRender(group: SidebarGroup): boolean {
  return group.pinnedEmpty || sidebarGroupHasLiveWorkspace(group);
}

// Workspaces whose primary session (`sessions[0]`, the triage target) is not archived.
export function archivableWorkspaces(group: SidebarGroup): Workspace[] {
  return group.workspaces
    .map((v) => v.workspace)
    .filter((ws) => {
      const primary = ws.sessions[0];
      return primary != null && primary.archived_at == null;
    });
}

// Repo-axis group with its workspaces split into user-group subgroups.
export interface NestedSidebarGroup {
  repo: SidebarGroup;
  subgroups: SidebarGroup[];
}

// Repo order, appearance and collapse come from the repo axis; subgroups split each repo's workspaces.
export function buildNestedSidebarGroups(
  repoGroups: RepoGroup[],
  opts: {
    idleDecayWindowMs: number;
    sortMode: SidebarSortMode;
    pluginSort?: PluginSortContext;
    pluginAttention?: ReadonlySet<string>;
    isSubgroupCollapsed: (repoId: string, groupPath: string) => boolean;
  },
): NestedSidebarGroup[] {
  return repoGroups.map((repoGroup) => {
    const repo = repoGroupToSidebarGroup(repoGroup);
    const subgroups = buildSessionGroups(repoGroup.workspaces, {
      idleDecayWindowMs: opts.idleDecayWindowMs,
      sortMode: opts.sortMode,
      pluginSort: opts.pluginSort,
      pluginAttention: opts.pluginAttention,
      isCollapsed: (_groupId, groupPath) => opts.isSubgroupCollapsed(repo.id, groupPath),
    });
    return {
      repo: {
        ...repo,
        capabilities: { ...repo.capabilities, reorder: false },
      },
      subgroups,
    };
  });
}

export function nestedSidebarGroupHasLiveWorkspace(group: NestedSidebarGroup): boolean {
  return group.subgroups.some(sidebarGroupHasLiveWorkspace);
}

export function nestedSidebarGroupShouldRender(group: NestedSidebarGroup): boolean {
  return group.repo.pinnedEmpty || group.subgroups.some(sidebarGroupShouldRender);
}

// A partition of repos by host-scoped remote owner.
export interface OrgNestedGroup {
  org: SidebarGroup;
  repos: SidebarGroup[];
}

// Repo properties and order come from the repo axis; collapse is keyed per org.
export function buildOrgGroups(
  repoGroups: RepoGroup[],
  opts: {
    isOrgCollapsed: (orgId: string) => boolean;
    isRepoCollapsed: (orgId: string, repoId: string) => boolean;
  },
): OrgNestedGroup[] {
  const byOrg = new Map<string, RepoGroup[]>();
  const order: string[] = [];

  for (const repoGroup of repoGroups) {
    const orgId = repoGroup.remoteOwnerKey ?? NO_ORG_GROUP_ID;
    const bucket = byOrg.get(orgId);
    if (bucket) {
      bucket.push(repoGroup);
    } else {
      byOrg.set(orgId, [repoGroup]);
      order.push(orgId);
    }
  }

  const result: OrgNestedGroup[] = order.map((orgId) => {
    const members = byOrg.get(orgId)!;
    const repos = members.map((repoGroup) => {
      const repo = repoGroupToSidebarGroup(repoGroup);
      return {
        ...repo,
        collapsed: opts.isRepoCollapsed(orgId, repo.id),
        capabilities: { ...repo.capabilities, reorder: false },
      };
    });
    const workspaces = repos.flatMap((r) => r.workspaces);
    const hasActive = repos.some((r) => r.status === "active");
    // `orgId` is the host-scoped key, so read the display owner off a member.
    const displayName = orgId === NO_ORG_GROUP_ID ? "No organization" : (members[0]?.remoteOwner ?? orgId);
    const org: SidebarGroup = {
      id: orgId,
      kind: "org",
      displayName,
      defaultDisplayName: displayName,
      alias: null,
      color: null,
      remoteOwnerKey: orgId === NO_ORG_GROUP_ID ? null : orgId,
      workspaces,
      status: hasActive ? "active" : "idle",
      collapsed: opts.isOrgCollapsed(orgId),
      capabilities: { appearance: false, reorder: false, create: "generic" },
      registeredProjects: [],
      pinned: false,
      pinnedEmpty: false,
    };
    return { org, repos };
  });

  result.sort((a, b) => {
    if (a.org.id === NO_ORG_GROUP_ID) return 1;
    if (b.org.id === NO_ORG_GROUP_ID) return -1;
    return a.org.displayName.localeCompare(b.org.displayName);
  });

  return result;
}

export function orgNestedGroupShouldRender(group: OrgNestedGroup): boolean {
  return group.repos.some(sidebarGroupShouldRender);
}
