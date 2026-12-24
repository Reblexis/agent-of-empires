import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionResponse } from "../lib/types";
import { DEFAULT_PERSISTENT_TERMINALS, normalizePersistentTerminalLimit } from "../lib/persistentTerminals";
import { ForYouPane } from "./ForYouPane";
import { PhoneViewSwitch } from "./PhoneViewSwitch";
import { canChat } from "../lib/session";
import { TerminalView } from "./TerminalView";

interface Props {
  profile?: string;
  active?: boolean;
  readOnly?: boolean;
  workspaceForYou?: boolean;
  activeSessionId: string;
  sessions: SessionResponse[];
  persistent: boolean;
  maxPersistentTerminals?: number;
}

export function TerminalSessionStack({
  profile,
  active = true,
  readOnly,
  workspaceForYou,
  activeSessionId,
  sessions,
  persistent,
  maxPersistentTerminals = DEFAULT_PERSISTENT_TERMINALS,
}: Props) {
  const [showingQueue, setQueue] = useState(false);
  const chooseView = useRef<((read: boolean) => void) | null>(null);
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

  useEffect(() => {
    if (!active) return;
    const inspect = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== activeSessionId) return;
      chooseView.current?.(false);
      setQueue(false);
    };
    window.addEventListener("aoe:inspect-queue", inspect);
    return () => window.removeEventListener("aoe:inspect-queue", inspect);
  }, [active, activeSessionId]);

  if (!activeSession) return null;

  const leave = (read: boolean) => {
    chooseView.current?.(read);
    setQueue(false);
  };
  const pane = showingQueue && (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex justify-end border-b border-surface-700/60 bg-surface-900 px-2 py-1.5">
        <PhoneViewSwitch
          reading={false}
          forYou
          forYouCount={activeSession.for_you}
          onRead={canChat(activeSession) ? () => leave(true) : undefined}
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
        overdue={activeSession.queue_overdue}
        onInspectQueue={() => leave(false)}
        inputMissing={activeSession.queue_input_missing}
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
        const selected = sessionId === activeSessionId && !showingQueue;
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
              chooseView={sessionId === activeSessionId ? chooseView : undefined}
              onShowForYou={() => setQueue(true)}
              workspaceForYou={workspaceForYou}
              readOnly={readOnly}
              session={session}
              active={active && selected}
            />
          </div>
        );
      })}
    </div>
  );
}
