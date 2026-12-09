import { PhoneViewSwitch } from "./PhoneViewSwitch";
import { useState } from "react";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { safeGetItem, safeSetItem } from "../lib/safeStorage";
import type { SessionResponse } from "../lib/types";
import { ForYouPane } from "./ForYouPane";
import { LiveTerminalView } from "./LiveTerminalView";
import { ReadingPane } from "./ReadingPane";

interface Props {
  session: SessionResponse;
  active?: boolean;
  readOnly?: boolean;
}

/** Per browser: "terminal" once the reader chose the terminal on a touch device; anything else is the Read view. */
export const PHONE_VIEW_KEY = "aoe-phone-session-view";

/**
 * Agent terminal: the capture-snapshot live view (the TUI's live-mode architecture, native scroll, send-keys
 * input, no PTY attach). A touch device opens the Read view first (docs/guides/web/terminal.md); the terminal is
 * not mounted while it shows, so the phone does not resize the pane. On a touch device For you, the session's
 * queue (docs/guides/session-for-you.md), is one tap from either.
 */
export function TerminalView({ session, active = true, readOnly }: Props) {
  const coarse = useIsCoarsePointer();
  const [reading, setReading] = useState(() => safeGetItem(PHONE_VIEW_KEY) !== "terminal");
  const [forYou, setForYou] = useState(false);
  // Sessions whose transcript aoe cannot read fall back to the terminal, without changing the stored choice.
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const choose = (next: boolean) => {
    setForYou(false);
    setReading(next);
    safeSetItem(PHONE_VIEW_KEY, next ? "read" : "terminal");
  };
  const count = session.for_you ?? 0;
  const canRead = unreadable !== session.id;

  if (coarse && forYou) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex justify-end border-b border-surface-700/60 bg-surface-900 px-2 py-1.5">
          <PhoneViewSwitch
            reading={reading && canRead}
            forYou
            forYouCount={count}
            onRead={canRead ? () => choose(true) : undefined}
            onTerminal={() => choose(false)}
            onForYou={() => {}}
          />
        </div>
        <ForYouPane key={session.id} sessionId={session.id} readOnly={readOnly} queued={session.queued_messages} />
      </div>
    );
  }
  if (coarse && reading && canRead) {
    return (
      <ReadingPane
        sessionId={session.id}
        active={active}
        onShowTerminal={() => choose(false)}
        onShowForYou={() => setForYou(true)}
        forYouCount={count}
        onUnavailable={() => setUnreadable(session.id)}
      />
    );
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <LiveTerminalView session={session} active={active} />
      {coarse && (
        <PhoneViewSwitch
          reading={false}
          forYouCount={count}
          onRead={canRead ? () => choose(true) : undefined}
          onTerminal={() => {}}
          onForYou={() => setForYou(true)}
          className="absolute right-2 top-2 z-20"
        />
      )}
    </div>
  );
}
