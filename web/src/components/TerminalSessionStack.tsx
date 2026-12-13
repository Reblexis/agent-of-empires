import { useEffect, useMemo, useState } from "react";
import type { SessionResponse } from "../lib/types";
import { DEFAULT_PERSISTENT_TERMINALS, normalizePersistentTerminalLimit } from "../lib/persistentTerminals";
import { ForYouPane } from "./ForYouPane";
import { PhoneViewSwitch } from "./PhoneViewSwitch";
import { safeSetItem } from "../lib/safeStorage";
import { TerminalView, PHONE_VIEW_KEY } from "./TerminalView";

interface Props {
  profile?: string;
  active?: boolean;
  readOnly?: boolean;
  activeSessionId: string;
  sessions: SessionResponse[];
  persistent: boolean;
  maxPersistentTerminals?: number;
}

export function TerminalSessionStack({
  profile,
  active = true,
  readOnly,
  activeSessionId,
  sessions,
  persistent,
  maxPersistentTerminals = DEFAULT_PERSISTENT_TERMINALS,
}: Props) {
  const [queue, setQueue] = useState<{ unreadable?: string } | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const limit = normalizePersistentTerminalLimit(maxPersistentTerminals);
  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const activeSession = sessionsById.get(activeSessionId);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (!persistent) {
        setRecentIds([]);
        return;
      }
      setRecentIds((ids) => {
        const inactiveLimit = Math.max(0, limit - 1);
        const inactive = ids
          .filter((id) => id !== activeSessionId)
          .filter((id) => sessionsById.has(id))
          .slice(0, inactiveLimit);
        const next = [activeSessionId, ...inactive];
        return next.join("\0") === ids.join("\0") ? ids : next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, limit, persistent, sessionsById]);

  if (!activeSession) return null;

  const leave = (read: boolean) => {
    safeSetItem(PHONE_VIEW_KEY, read ? "read" : "terminal");
    setQueue(null);
  };
  const pane = queue && (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex justify-end border-b border-surface-700/60 bg-surface-900 px-2 py-1.5">
        <PhoneViewSwitch
          reading={false}
          forYou
          forYouCount={activeSession.for_you}
          onRead={queue.unreadable !== activeSessionId ? () => leave(true) : undefined}
          onTerminal={() => leave(false)}
          onForYou={() => {}}
        />
      </div>
      <ForYouPane
        profile={profile}
        sessions={sessions}
        sessionId={activeSessionId}
        readOnly={readOnly}
        queued={activeSession.queued_messages}
      />
    </div>
  );
  const visibleIds = persistent
    ? [activeSessionId, ...recentIds.filter((id) => id !== activeSessionId)]
    : [activeSessionId];

  return (
    <div className="flex-1 min-h-0 overflow-hidden relative">
      {pane}
      {visibleIds.map((sessionId) => {
        const session = sessionsById.get(sessionId);
        if (!session) return null;
        const selected = sessionId === activeSessionId;
        if (selected && queue) return null;
        return (
          <div
            key={sessionId}
            aria-hidden={!selected}
            className={
              selected
                ? "absolute inset-0 flex flex-col min-h-0"
                : "absolute inset-0 flex flex-col min-h-0 invisible pointer-events-none"
            }
          >
            <TerminalView
              onShowForYou={(canRead) => setQueue({ unreadable: canRead ? undefined : sessionId })}
              session={session}
              active={active && selected}
            />
          </div>
        );
      })}
    </div>
  );
}
