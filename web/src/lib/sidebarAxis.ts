import { safeGetItem, safeSetItem } from "./safeStorage";

/** Which organisation axis the sidebar groups sessions by: the auto-derived
 *  repository axis (default, the original behavior), the org axis derived
 *  from each repo's remote owner (any hosted git remote, not just GitHub),
 *  the user-defined group axis backed by each session's `group_path`, or
 *  the nested `repo+group` axis that keeps repository headers and nests
 *  user groups inside each one. Per-browser, like the sort mode. See
 *  #1234, #1720, #3283. */
export type SidebarAxis = "task" | "repo" | "org" | "group" | "repo+group";

// A new key since by-task became the default, so a browser that stored the old default lands on it once.
export const SIDEBAR_AXIS_KEY = "aoe-sidebar-axis-v2";

export function loadSidebarAxis(): SidebarAxis {
  const value = safeGetItem(SIDEBAR_AXIS_KEY);
  return value === "repo" || value === "org" || value === "group" || value === "repo+group" ? value : "task";
}

export function saveSidebarAxis(axis: SidebarAxis): void {
  safeSetItem(SIDEBAR_AXIS_KEY, axis);
}
