// Built-in dockable panes; plugin panes come from the `pane` UI slot.

import {
  Bot,
  CalendarClock,
  FileDiff,
  FolderTree,
  MessageSquareText,
  ClipboardList,
  LogIn,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";

export type BuiltinPaneId = "diff" | "terminal" | "agents" | "files" | "timeline" | "taskinfo" | "foryou" | "input";

export type DockLocation = "right" | "bottom";

export interface PaneDescriptor {
  id: BuiltinPaneId;
  title: string;
  icon: LucideIcon;
  defaultDock: DockLocation;
}

export const BUILTIN_PANES: PaneDescriptor[] = [
  { id: "foryou", title: "For you", icon: MessageSquareText, defaultDock: "right" },
  { id: "taskinfo", title: "Task info", icon: ClipboardList, defaultDock: "right" },
  { id: "timeline", title: "Timeline", icon: CalendarClock, defaultDock: "right" },
  { id: "input", title: "Input", icon: LogIn, defaultDock: "right" },
  { id: "diff", title: "Diff", icon: FileDiff, defaultDock: "right" },
  { id: "files", title: "Files", icon: FolderTree, defaultDock: "right" },
  { id: "terminal", title: "Terminal", icon: SquareTerminal, defaultDock: "right" },
  { id: "agents", title: "Sub agents", icon: Bot, defaultDock: "right" },
];

// Terminals are the only multi-instance pane: tab `terminal:<n>` maps to tmux index n.
export const TERMINAL_KIND = "terminal";

// Strict, so a malformed id cannot alias a real tmux index.
const TERMINAL_TAB_ID_RE = /^terminal:(\d+)$/;

export function terminalTabId(index: number): string {
  return `terminal:${index}`;
}

export function isTerminalTabId(id: string): boolean {
  return TERMINAL_TAB_ID_RE.test(id);
}

/** 0 for anything malformed. */
export function terminalIndexOf(id: string): number {
  const m = TERMINAL_TAB_ID_RE.exec(id);
  return m ? Number.parseInt(m[1]!, 10) : 0;
}

export function currentPane(id: string) {
  if (id === "context" || id === "utility") return "taskinfo";
  return id === "inbox" ? "foryou" : id;
}
