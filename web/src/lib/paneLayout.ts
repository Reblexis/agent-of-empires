import { useCallback, useEffect, useMemo, useState } from "react";

import { useLatestRef } from "../hooks/useLatestRef";
import { getWebSettingsSnapshot, useWebSettings } from "../hooks/useWebSettings";
import { safeGetItem, safeSetItem } from "./safeStorage";
import {
  currentPane,
  type BuiltinPaneId,
  BUILTIN_PANES,
  isTerminalTabId,
  terminalTabId,
  type DockLocation,
} from "./panes";

const LAYOUT_KEY = "aoe-pane-layout-v2";
// v1 per-browser layout, read once to seed the v2 per-session template.
const LEGACY_V1_KEY = "aoe-pane-layout";
// The pre-pane single right-column collapse flag.
const LEGACY_COLLAPSED_KEY = "aoe-right-collapsed";

/** `"diff"`, `"terminal:<n>"`, or `"plugin:<plugin>:<entry>"`. */
export type TabId = string;

export interface PaneGroup {
  tabs: TabId[];
  active: TabId | null;
  /** A right-dock column's width in px; unset shares the room left over. */
  width?: number;
  /** A right-dock column folded to a strip (docs/guides/web/dashboard.md). */
  collapsed?: boolean;
}

/** The narrowest a right-dock column gets. */
export const MIN_COLUMN_WIDTH = 260;

/** One session's tab layout. The right dock's groups are columns side by side; the bottom dock's sit side by side too. */
export interface DockLayout {
  right: PaneGroup[];
  bottom: PaneGroup[];
  // Never reused, so a new tab can't alias a just-closed terminal's tmux session.
  nextTerminalIndex: number;
  // Plugin tabs the user closed, so auto-add does not reopen them.
  closedPlugins: TabId[];
  // Collapsed docks keep their tabs.
  collapsed: Record<DockLocation, boolean>;
  // For you was given its own column once; after that it stays wherever the user puts it.
  forYouColumn?: true;
}

interface LayoutStore {
  version: 2;
  starterTabsRemoved: true;
  preferredTab: TabId | null;
  template: DockLayout;
  sessions: Record<string, DockLayout>;
}

const DOCKS: DockLocation[] = ["right", "bottom"];

function emptyDockLayout(): DockLayout {
  return { right: [], bottom: [], nextTerminalIndex: 1, closedPlugins: [], collapsed: { right: false, bottom: false } };
}

export function dockGroups(layout: DockLayout, dock: DockLocation): PaneGroup[] {
  return layout[dock];
}

export function dockTabs(layout: DockLayout, dock: DockLocation): TabId[] {
  return layout[dock].flatMap((g) => g.tabs);
}

export interface TabAddress {
  dock: DockLocation;
  group: number;
  index: number;
}

export function findTab(layout: DockLayout, tabId: TabId): TabAddress | null {
  for (const dock of DOCKS) {
    const groups = layout[dock];
    for (let group = 0; group < groups.length; group++) {
      const index = groups[group]!.tabs.indexOf(tabId);
      if (index >= 0) return { dock, group, index };
    }
  }
  return null;
}

export function isActiveTab(layout: DockLayout, tabId: TabId): boolean {
  const at = findTab(layout, tabId);
  return at ? layout[at.dock][at.group]!.active === tabId : false;
}

export function dockOf(layout: DockLayout, tabId: TabId): DockLocation | null {
  return findTab(layout, tabId)?.dock ?? null;
}

export function isDockCollapsed(layout: DockLayout, dock: DockLocation): boolean {
  return layout.collapsed[dock] === true;
}

function clone(layout: DockLayout): DockLayout {
  return {
    right: layout.right.map((g) => ({ ...g, tabs: [...g.tabs] })),
    bottom: layout.bottom.map((g) => ({ ...g, tabs: [...g.tabs] })),
    nextTerminalIndex: layout.nextTerminalIndex,
    closedPlugins: [...layout.closedPlugins],
    collapsed: { ...layout.collapsed },
    ...(layout.forYouColumn ? { forYouColumn: true as const } : {}),
  };
}

export function setDockCollapsed(layout: DockLayout, dock: DockLocation, collapsed: boolean): DockLayout {
  if (isDockCollapsed(layout, dock) === collapsed) return layout;
  const next = clone(layout);
  next.collapsed[dock] = collapsed;
  return next;
}

/** The group a new tab joins: the first that is not For you's own column, or a new one after it. */
function ensureGroup(layout: DockLayout, dock: DockLocation): PaneGroup {
  const own = (g: PaneGroup) => g.tabs.length === 1 && g.tabs[0] === "foryou";
  const found = layout[dock].find((g) => !own(g));
  if (found) return found;
  const group: PaneGroup = { tabs: [], active: null };
  layout[dock].push(group);
  return group;
}

/** Prunes on real tab count, so a group holding only an unloaded plugin tab survives. */
function pruneEmpty(layout: DockLayout, dock: DockLocation): void {
  layout[dock] = layout[dock].filter((g) => g.tabs.length > 0);
}

export function addTab(layout: DockLayout, dock: DockLocation, tabId: TabId, activate = true): DockLayout {
  if (dockOf(layout, tabId)) return layout; // already open somewhere
  const next = clone(layout);
  // For you opens as a column of its own, first.
  const group =
    tabId === "foryou" && dock === "right"
      ? (next.right.unshift({ tabs: [], active: null }), next.right[0]!)
      : ensureGroup(next, dock);
  group.tabs.push(tabId);
  if (activate || group.active === null) group.active = tabId;
  next.closedPlugins = next.closedPlugins.filter((id) => id !== tabId);
  return next;
}

export function removeTab(layout: DockLayout, tabId: TabId): DockLayout {
  const at = findTab(layout, tabId);
  if (!at) return layout;
  const next = clone(layout);
  const group = next[at.dock][at.group]!;
  group.tabs.splice(at.index, 1);
  if (group.active === tabId) {
    group.active = group.tabs[at.index] ?? group.tabs[group.tabs.length - 1] ?? null;
  }
  if (
    (tabId.startsWith("plugin:") || tabId === "taskinfo" || tabId === "timeline" || tabId === "foryou") &&
    !next.closedPlugins.includes(tabId)
  ) {
    next.closedPlugins.push(tabId);
  }
  pruneEmpty(next, at.dock);
  return next;
}

function ensureTimelineTab(layout: DockLayout): DockLayout {
  if (layout.closedPlugins.includes("timeline") || findTab(layout, "timeline")) return layout;
  return addTab(layout, "right", "timeline", false);
}

/** For you starts as a right-dock column of its own, first, beside the terminal (docs/guides/session-for-you.md).
 *  That is done once per layout: afterwards it stays wherever the user drags it. */
function ensureForYouTab(layout: DockLayout): DockLayout {
  if (layout.closedPlugins.includes("foryou")) return layout;
  const at = findTab(layout, "foryou");
  if (layout.forYouColumn && at) return layout;
  if (!at) return { ...addTab(layout, "right", "foryou", false), forYouColumn: true };
  const next = clone(layout);
  next.forYouColumn = true;
  if (at.dock === "bottom" || next.right[at.group]!.tabs.length === 1) return next;
  const group = next.right[at.group]!;
  group.tabs = group.tabs.filter((t) => t !== "foryou");
  if (group.active === "foryou") group.active = group.tabs[0] ?? null;
  next.right.unshift({ tabs: ["foryou"], active: "foryou" });
  return next;
}

/** Set a right-dock column's width, never under [`MIN_COLUMN_WIDTH`]. */
export function setGroupWidth(layout: DockLayout, group: number, width: number): DockLayout {
  const g = layout.right[group];
  if (!g) return layout;
  const next = clone(layout);
  next.right[group]!.width = Math.max(MIN_COLUMN_WIDTH, Math.round(width));
  return next;
}

/** Fold a right-dock column to a strip, or open it again. */
export function setGroupCollapsed(layout: DockLayout, group: number, collapsed: boolean): DockLayout {
  const g = layout.right[group];
  if (!g || !!g.collapsed === collapsed) return layout;
  const next = clone(layout);
  if (collapsed) next.right[group]!.collapsed = true;
  else delete next.right[group]!.collapsed;
  return next;
}

const ensureAlwaysOnTabs = (layout: DockLayout) => ensureForYouTab(ensureTimelineTab(layout));

/** Add TaskInfo to older layouts unless explicitly closed. */
export function ensureTaskInfoTab(layout: DockLayout): DockLayout {
  if (layout.closedPlugins.includes("taskinfo")) return layout;
  if (findTab(layout, "taskinfo")) return layout;
  return addTab(layout, "right", "taskinfo", true);
}

export function setActive(layout: DockLayout, dock: DockLocation, tabId: TabId): DockLayout {
  const gi = layout[dock].findIndex((g) => g.tabs.includes(tabId));
  if (gi < 0 || layout[dock][gi]!.active === tabId) return layout;
  const next = clone(layout);
  next[dock][gi]!.active = tabId;
  return next;
}

function clampIndex(index: number, max: number): number {
  return Math.max(0, Math.min(Math.floor(index), max));
}

/** An existing group (`group` + `index`) or, with `newGroup`, a fresh group spliced in at `group`. */
export interface PlaceTarget {
  dock: DockLocation;
  group: number;
  index?: number;
  newGroup?: boolean;
}

/** Move `tabId` to `target`; `index` is measured after removal from the source. A within-group reorder keeps the active tab; moving into another group activates it there. Never marks a plugin tab as closed. */
export function placeTab(layout: DockLayout, tabId: TabId, target: PlaceTarget): DockLayout {
  const src = findTab(layout, tabId);
  if (!src) return layout;
  const next = clone(layout);
  const srcGroup = next[src.dock][src.group]!;
  const srcActive = srcGroup.active;
  srcGroup.tabs.splice(src.index, 1);
  if (srcActive === tabId) {
    srcGroup.active = srcGroup.tabs[src.index] ?? srcGroup.tabs[srcGroup.tabs.length - 1] ?? null;
  }
  let srcPruned = false;
  if (srcGroup.tabs.length === 0) {
    next[src.dock].splice(src.group, 1);
    srcPruned = true;
  }
  // Removing the source group renumbers later groups in the same dock.
  let groupIdx = target.group;
  if (srcPruned && src.dock === target.dock && src.group < groupIdx) groupIdx--;
  const destGroups = next[target.dock];
  if (target.newGroup) {
    destGroups.splice(clampIndex(groupIdx, destGroups.length), 0, { tabs: [tabId], active: tabId });
  } else {
    const dest = destGroups[groupIdx];
    if (!dest) return layout;
    dest.tabs.splice(clampIndex(target.index ?? dest.tabs.length, dest.tabs.length), 0, tabId);
    const sameGroup = !srcPruned && src.dock === target.dock && src.group === groupIdx;
    dest.active = sameGroup ? srcActive : tabId;
  }
  next.closedPlugins = next.closedPlugins.filter((id) => id !== tabId);
  return next;
}

export function moveTab(layout: DockLayout, tabId: TabId, toDock: DockLocation): DockLayout {
  const from = dockOf(layout, tabId);
  if (!from || from === toDock) return layout;
  const groups = layout[toDock];
  if (groups.length === 0) return placeTab(layout, tabId, { dock: toDock, group: 0, newGroup: true });
  const last = groups.length - 1;
  return placeTab(layout, tabId, { dock: toDock, group: last, index: groups[last]!.tabs.length });
}

export function addTerminal(layout: DockLayout, dock: DockLocation): { layout: DockLayout; tabId: TabId } {
  const tabId = terminalTabId(layout.nextTerminalIndex);
  const next = addTab(layout, dock, tabId);
  next.nextTerminalIndex = layout.nextTerminalIndex + 1;
  return { layout: next, tabId };
}

export function removeAllTerminals(layout: DockLayout): DockLayout {
  let next = layout;
  for (const dock of DOCKS) {
    for (const id of [...dockTabs(layout, dock)]) {
      if (isTerminalTabId(id)) next = removeTab(next, id);
    }
  }
  return next;
}

/** Add available plugin panes that are neither open nor closed, leaving open ones in place. */
export function syncPluginTabs(layout: DockLayout, available: { id: TabId; defaultDock: DockLocation }[]): DockLayout {
  let next = layout;
  for (const p of available) {
    if (dockOf(next, p.id)) continue;
    if (next.closedPlugins.includes(p.id)) continue;
    // Auto-added plugin tabs don't steal focus.
    next = addTab(next, p.defaultDock, p.id, false);
  }
  return next;
}

// Sub agents and Files are opt-in, so they never auto-open as empty tabs.
const AUTO_OPEN_PANES = BUILTIN_PANES.filter(
  (p) => p.id !== "agents" && p.id !== "files" && p.id !== "timeline" && p.id !== "foryou",
);

// Panes that existed in the v1 layout schema. Migration must only carry these:
// a pane that postdates v1 (taskinfo) can never have been "open" in a v1
// layout, so the absent-key-means-open default must not apply to it.
const V1_PANES = AUTO_OPEN_PANES.filter((p) => p.id === "diff" || p.id === "terminal");

function defaultTemplate(): DockLayout {
  // Narrow viewports start empty and use the mobile picker.
  const open = typeof window !== "undefined" && window.innerWidth >= 768;
  const base = emptyDockLayout();
  if (!open) return base;
  let l: DockLayout = base;
  for (const p of AUTO_OPEN_PANES) {
    const tabId = p.id === "terminal" ? terminalTabId(0) : p.id;
    l = addTab(l, p.defaultDock, tabId, false);
  }
  return setActive(l, "right", "taskinfo");
}

function migrateTemplate(): DockLayout {
  const v1 = safeGetItem(LEGACY_V1_KEY);
  if (v1) {
    try {
      const parsed = JSON.parse(v1) as Record<string, unknown>;
      let l = emptyDockLayout();
      for (const p of V1_PANES) {
        const v = parsed[p.id];
        let open = true;
        let dock: DockLocation = p.defaultDock;
        if (typeof v === "boolean") {
          open = v; // phase-1 bare boolean shape
        } else if (v && typeof v === "object") {
          const s = v as Record<string, unknown>;
          if (typeof s.open === "boolean") open = s.open;
          if (s.dock === "right" || s.dock === "bottom") dock = s.dock;
        }
        if (open) {
          const tabId = p.id === "terminal" ? terminalTabId(0) : p.id;
          l = addTab(l, dock, tabId, false);
        }
      }
      return l;
    } catch {
      // Fall through to the collapsed flag and defaults.
    }
  }
  const collapsed = safeGetItem(LEGACY_COLLAPSED_KEY);
  if (collapsed === "1") return emptyDockLayout();
  if (collapsed === "0") {
    let l = emptyDockLayout();
    for (const p of V1_PANES) {
      const tabId = p.id === "terminal" ? terminalTabId(0) : p.id;
      l = addTab(l, p.defaultDock, tabId, false);
    }
    return l;
  }
  return defaultTemplate();
}

function normalizeGroups(v: unknown): PaneGroup[] {
  if (!Array.isArray(v)) return [];
  const groups: PaneGroup[] = [];
  for (const g of v) {
    if (!g || typeof g !== "object") continue;
    const o = g as Record<string, unknown>;
    const tabs = Array.isArray(o.tabs) ? o.tabs.filter((t): t is string => typeof t === "string") : [];
    if (tabs.length === 0) continue;
    const active = typeof o.active === "string" && tabs.includes(o.active) ? o.active : tabs[0]!;
    const group: PaneGroup = { tabs, active };
    if (typeof o.width === "number" && o.width >= MIN_COLUMN_WIDTH) group.width = Math.round(o.width);
    if (o.collapsed === true) group.collapsed = true;
    groups.push(group);
  }
  return groups;
}

/** A corrupted store with one id in two docks would give dnd-kit duplicate sortable ids. */
function dropDuplicates(group: PaneGroup[], seen: Set<TabId>): PaneGroup[] {
  return group
    .map((g) => {
      const tabs = g.tabs.filter((t) => {
        if (seen.has(t)) return false;
        seen.add(t);
        return true;
      });
      const active = g.active && tabs.includes(g.active) ? g.active : (tabs[0] ?? null);
      return { ...g, tabs, active };
    })
    .filter((g) => g.tabs.length > 0);
}

function normalizeDock(v: unknown): DockLayout {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const seen = new Set<TabId>();
  const collapsed = (o.collapsed && typeof o.collapsed === "object" ? o.collapsed : {}) as Record<string, unknown>;
  return {
    right: dropDuplicates(normalizeGroups(o.right), seen),
    bottom: dropDuplicates(normalizeGroups(o.bottom), seen),
    nextTerminalIndex:
      typeof o.nextTerminalIndex === "number" && o.nextTerminalIndex >= 1 ? Math.floor(o.nextTerminalIndex) : 1,
    closedPlugins: Array.isArray(o.closedPlugins)
      ? o.closedPlugins.filter((t): t is string => typeof t === "string")
      : [],
    collapsed: {
      right: collapsed.right === true,
      bottom: collapsed.bottom === true,
    },
    ...(o.forYouColumn === true ? { forYouColumn: true as const } : {}),
  };
}

function migratePanels(layout: DockLayout, preferred: unknown) {
  const groups = [...layout.right, ...layout.bottom];
  const ids = groups.flatMap((g) => g.tabs);
  const old = (id: string) => currentPane(id) !== id;
  if (!ids.some(old) && !layout.closedPlugins.some(old)) return layout;
  const candidates = ids.filter((id) => currentPane(id) === "taskinfo");
  const keep =
    candidates.find((id) => id === preferred && isActiveTab(layout, id)) ??
    candidates.find((id) => isActiveTab(layout, id)) ??
    candidates[0];
  for (const dock of DOCKS) {
    layout[dock] = layout[dock].flatMap((g) => {
      const tabs = g.tabs
        .filter((id) => (id === "inbox" ? !ids.includes("foryou") : currentPane(id) !== "taskinfo" || id === keep))
        .map(currentPane);
      const active = g.active && currentPane(g.active);
      return tabs.length ? [{ ...g, tabs, active: active && tabs.includes(active) ? active : tabs[0]! }] : [];
    });
  }
  layout.closedPlugins = layout.closedPlugins.filter((id) => !old(id) && id !== "foryou");
  if (
    ids.includes("inbox") &&
    !ids.includes("foryou") &&
    groups.some((g) => g.tabs.length === 1 && g.active === "inbox")
  )
    layout.forYouColumn = true;
  return ensureForYouTab(ensureTaskInfoTab(layout));
}

function loadStore(): LayoutStore {
  const raw = safeGetItem(LAYOUT_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && parsed.version === 2) {
        const sessionsRaw = (parsed.sessions ?? {}) as Record<string, unknown>;
        const sessions: Record<string, DockLayout> = {};
        for (const [id, layout] of Object.entries(sessionsRaw)) {
          const normalized = migratePanels(normalizeDock(layout), parsed.preferredTab);
          sessions[id] =
            parsed.starterTabsRemoved === true
              ? normalized
              : removeTab(removeTab(normalized, "diff"), terminalTabId(0));
        }
        return {
          version: 2,
          starterTabsRemoved: true,
          preferredTab: typeof parsed.preferredTab === "string" ? currentPane(parsed.preferredTab) : null,
          template: migratePanels(normalizeDock(parsed.template), parsed.preferredTab),
          sessions,
        };
      }
    } catch {
      // Malformed JSON: fall through to migration and defaults.
    }
  }
  return { version: 2, starterTabsRemoved: true, preferredTab: null, template: migrateTemplate(), sessions: {} };
}

function preferTab(layout: DockLayout, tabId: TabId | null): DockLayout {
  if (!tabId) return layout;
  const at = findTab(layout, tabId);
  return at ? setActive(layout, at.dock, tabId) : layout;
}

export interface PaneLayoutApi {
  layout: DockLayout;
  /** No-op if already open anywhere. */
  openTab: (tabId: TabId, dock: DockLocation) => void;
  addTerminal: (dock: DockLocation) => void;
  closeTab: (tabId: TabId) => void;
  activateTab: (dock: DockLocation, tabId: TabId) => void;
  moveTab: (tabId: TabId, toDock: DockLocation) => void;
  placeTab: (tabId: TabId, target: PlaceTarget) => void;
  toggleKind: (kind: BuiltinPaneId, defaultDock: DockLocation) => void;
  togglePlugin: (id: TabId, defaultDock: DockLocation) => void;
  syncPlugins: (available: { id: TabId; defaultDock: DockLocation }[]) => void;
  setDockCollapsed: (dock: DockLocation, collapsed: boolean) => void;
  /** A right-dock column's width, by its group index. */
  setGroupWidth: (group: number, width: number) => void;
  /** Fold or open a right-dock column, by its group index. */
  setGroupCollapsed: (group: number, collapsed: boolean) => void;
}

function revealDock(layout: DockLayout, dock: DockLocation): DockLayout {
  return setDockCollapsed(layout, dock, false);
}

function openOrRevealTab(layout: DockLayout, tabId: TabId, defaultDock: DockLocation): DockLayout {
  const at = findTab(layout, tabId);
  if (at) return revealDock(setActive(layout, at.dock, tabId), at.dock);
  return revealDock(addTab(layout, defaultDock, tabId), defaultDock);
}

function activateOrRevealTab(layout: DockLayout, dock: DockLocation, tabId: TabId): DockLayout {
  if (!layout[dock].some((g) => g.tabs.includes(tabId))) return layout;
  return revealDock(setActive(layout, dock, tabId), dock);
}

function terminalTabs(layout: DockLayout): { id: TabId; dock: DockLocation }[] {
  return DOCKS.flatMap((dock) =>
    dockTabs(layout, dock)
      .filter(isTerminalTabId)
      .map((id) => ({ id, dock })),
  );
}

export interface AutoOpenPanePrefs {
  diff: boolean;
  terminal: boolean;
}

/** Strip auto-open panes from the template at seed time, so the prefs affect existing users but only new sessions. Purely subtractive. */
export function seedLayout(template: DockLayout, prefs: AutoOpenPanePrefs): DockLayout {
  let l = template;
  if (!prefs.diff) l = removeTab(l, "diff");
  if (!prefs.terminal) l = removeAllTerminals(l);
  return l;
}

/** `outsideRepository` drops Diff from the seed only, so a Diff tab the user opened stays; `null` (not yet known) seeds no Diff. */
export function usePaneLayout(sessionId: string | null, outsideRepository: boolean | null = false): PaneLayoutApi {
  const [store, setStore] = useState(loadStore);
  const { settings } = useWebSettings();
  const { autoOpenDiffPane, autoOpenTerminalPane } = settings;
  const outsideRepositoryRef = useLatestRef(outsideRepository);
  useEffect(() => {
    safeSetItem(LAYOUT_KEY, JSON.stringify(store));
  }, [store]);

  const layout = useMemo(
    () =>
      sessionId
        ? preferTab(
            ensureAlwaysOnTabs(
              ensureTaskInfoTab(
                store.sessions[sessionId] ??
                  seedLayout(store.template, {
                    diff: autoOpenDiffPane && outsideRepository === false,
                    terminal: autoOpenTerminalPane,
                  }),
              ),
            ),
            store.preferredTab,
          )
        : emptyDockLayout(),
    [store, sessionId, autoOpenDiffPane, autoOpenTerminalPane, outsideRepository],
  );

  const mutate = useCallback(
    (fn: (l: DockLayout) => DockLayout, selected?: TabId | ((l: DockLayout) => TabId)) => {
      if (!sessionId) return;
      setStore((s) => {
        // Read prefs synchronously: depending on `settings` would rebuild the pane API on any setting change.
        const prefs = getWebSettingsSnapshot();
        const current = preferTab(
          ensureAlwaysOnTabs(
            ensureTaskInfoTab(
              s.sessions[sessionId] ??
                seedLayout(s.template, {
                  diff: prefs.autoOpenDiffPane && outsideRepositoryRef.current === false,
                  terminal: prefs.autoOpenTerminalPane,
                }),
            ),
          ),
          s.preferredTab,
        );
        const updated = fn(current);
        const chosen = typeof selected === "function" ? selected(updated) : selected;
        const preferredTab = chosen && isActiveTab(updated, chosen) ? chosen : s.preferredTab;
        if (updated === current && s.sessions[sessionId] === current && preferredTab === s.preferredTab) return s;
        return { ...s, preferredTab, sessions: { ...s.sessions, [sessionId]: updated } };
      });
    },
    [sessionId, outsideRepositoryRef],
  );

  const openTab = useCallback(
    (tabId: TabId, dock: DockLocation) => mutate((l) => openOrRevealTab(l, tabId, dock), tabId),
    [mutate],
  );
  const addTerminalCb = useCallback(
    (dock: DockLocation) =>
      mutate(
        (l) => revealDock(addTerminal(l, dock).layout, dock),
        (l) => terminalTabId(l.nextTerminalIndex - 1),
      ),
    [mutate],
  );
  const closeTab = useCallback((tabId: TabId) => mutate((l) => removeTab(l, tabId)), [mutate]);
  const activateTab = useCallback(
    (dock: DockLocation, tabId: TabId) => mutate((l) => activateOrRevealTab(l, dock, tabId), tabId),
    [mutate],
  );
  const moveTabCb = useCallback(
    (tabId: TabId, toDock: DockLocation) =>
      mutate((l) => {
        const next = moveTab(l, tabId, toDock);
        return dockOf(next, tabId) === toDock ? revealDock(next, toDock) : next;
      }, tabId),
    [mutate],
  );
  const placeTabCb = useCallback(
    (tabId: TabId, target: PlaceTarget) =>
      mutate((l) => {
        const next = placeTab(l, tabId, target);
        return dockOf(next, tabId) === target.dock ? revealDock(next, target.dock) : next;
      }, tabId),
    [mutate],
  );
  const toggleKind = useCallback(
    (kind: BuiltinPaneId, defaultDock: DockLocation) =>
      mutate(
        (l) => {
          // Single-instance panes toggle their tab; terminals toggle the whole group.
          if (kind !== "terminal") {
            const at = findTab(l, kind);
            if (at) return isDockCollapsed(l, at.dock) ? openOrRevealTab(l, kind, defaultDock) : removeTab(l, kind);
            return openOrRevealTab(l, kind, defaultDock);
          }
          const terminals = terminalTabs(l);
          if (terminals.length === 0) return openOrRevealTab(l, terminalTabId(0), defaultDock);
          const visibleTerminal = terminals.find(({ dock }) => !isDockCollapsed(l, dock));
          if (visibleTerminal) return removeAllTerminals(l);
          const first = terminals[0]!;
          return activateOrRevealTab(l, first.dock, first.id);
        },
        (l) => (kind === "terminal" ? (terminalTabs(l).find(({ id }) => isActiveTab(l, id))?.id ?? "") : kind),
      ),
    [mutate],
  );
  const togglePlugin = useCallback(
    (id: TabId, defaultDock: DockLocation) =>
      mutate((l) => {
        const at = findTab(l, id);
        if (at) return isDockCollapsed(l, at.dock) ? openOrRevealTab(l, id, defaultDock) : removeTab(l, id);
        return openOrRevealTab(l, id, defaultDock);
      }, id),
    [mutate],
  );
  const syncPlugins = useCallback(
    (available: { id: TabId; defaultDock: DockLocation }[]) => mutate((l) => syncPluginTabs(l, available)),
    [mutate],
  );
  const setDockCollapsedCb = useCallback(
    (dock: DockLocation, collapsed: boolean) => mutate((l) => setDockCollapsed(l, dock, collapsed)),
    [mutate],
  );
  const setGroupWidthCb = useCallback(
    (group: number, width: number) => mutate((l) => setGroupWidth(l, group, width)),
    [mutate],
  );
  const setGroupCollapsedCb = useCallback(
    (group: number, collapsed: boolean) => mutate((l) => setGroupCollapsed(l, group, collapsed)),
    [mutate],
  );

  return {
    layout,
    openTab,
    addTerminal: addTerminalCb,
    closeTab,
    activateTab,
    moveTab: moveTabCb,
    placeTab: placeTabCb,
    toggleKind,
    togglePlugin,
    syncPlugins,
    setDockCollapsed: setDockCollapsedCb,
    setGroupWidth: setGroupWidthCb,
    setGroupCollapsed: setGroupCollapsedCb,
  };
}
