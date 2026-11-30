import { useState } from "react";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import type { SessionResponse } from "../lib/types";
import { LiveTerminalView } from "./LiveTerminalView";
import { ReadingPane } from "./ReadingPane";

interface Props {
  session: SessionResponse;
  active?: boolean;
}

/** Per browser: "terminal" once the reader chose the terminal on a touch device; anything else is the Read view. */
export const PHONE_VIEW_KEY = "aoe-phone-session-view";

/**
 * Agent terminal: the capture-snapshot live view (the TUI's live-mode architecture, native scroll, send-keys
 * input, no PTY attach). A touch device opens the Read view first (docs/guides/web/terminal.md); the terminal is
 * not mounted while it shows, so the phone does not resize the pane.
 */
export function TerminalView({ session, active = true }: Props) {
  const coarse = useIsCoarsePointer();
  const [reading, setReading] = useState(() => safeGetItem(PHONE_VIEW_KEY) !== "terminal");
  // Sessions whose transcript aoe cannot read fall back to the terminal, without changing the stored choice.
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const choose = (next: boolean) => {
    setReading(next);
    safeSetItem(PHONE_VIEW_KEY, next ? "read" : "terminal");
  };

  if (coarse && reading && unreadable !== session.id) {
    return (
      <ReadingPane
        sessionId={session.id}
        active={active}
        onShowTerminal={() => choose(false)}
        onUnavailable={() => setUnreadable(session.id)}
      />
    );
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <LiveTerminalView session={session} active={active} />
      {coarse && unreadable !== session.id && (
        <button
          type="button"
          data-testid="terminal-show-reading"
          onClick={() => choose(true)}
          className="absolute right-2 top-2 z-20 rounded-md border border-surface-700 bg-surface-900/90 px-3 py-1.5 text-sm text-text-primary"
        >
          Read
        </button>
      )}
    </div>
  );
}
