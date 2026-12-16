import { ClipboardList, Inbox, ListFilter, LogIn, MessageSquare, PanelLeft } from "lucide-react";
import type { RightPanelView } from "../lib/rightPanelView";

const views = [
  ["sessions", "Sessions", PanelLeft],
  ["agent", "Chat", MessageSquare],
  ["foryou", "For you", Inbox],
  ["taskinfo", "Task info", ClipboardList],
  ["timeline", "Timeline", ListFilter],
  ["input", "Input", LogIn],
] as const;

export function WorkspaceViews({
  active,
  count,
  available,
  onPick,
}: {
  active: RightPanelView | "sessions";
  count: number;
  available: readonly string[];
  onPick: (id: RightPanelView | "sessions") => void;
}) {
  return (
    <nav
      aria-label="Workspace views"
      className="flex shrink-0 border-t border-surface-700/60 bg-surface-850 pt-1 pb-[calc(4px+env(safe-area-inset-bottom))]"
    >
      {views.map(([id, label, Icon]) =>
        id === "sessions" || id === "agent" || available.includes(id) ? (
          <button
            key={id}
            type="button"
            aria-pressed={active === id}
            onClick={() => onPick(id)}
            className="flex flex-1 min-w-0 flex-col h-[50px] justify-center items-center gap-1 rounded-md text-[11px] font-medium text-text-secondary aria-pressed:bg-surface-700/50 aria-pressed:text-brand-400 transition-colors duration-200 ease-out"
          >
            <span className="relative">
              <Icon size={17} aria-hidden />
              {id === "foryou" && count > 0 && (
                <span className="absolute -top-1.5 left-3 rounded bg-brand-400 px-1 text-[10px] text-surface-950">
                  {count}
                </span>
              )}
            </span>
            {label}
          </button>
        ) : null,
      )}
    </nav>
  );
}
