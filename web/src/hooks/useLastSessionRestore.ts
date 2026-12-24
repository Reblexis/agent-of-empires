import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { safeGetItem, safeRemoveItem, safeSetItem } from "../lib/safeStorage";

export const LAST_SESSION_KEY = "aoe-last-session-id";

// A fresh load of the home address (browser tab or installed app) reopens the session last open
// in this browser; every fresh page load has `location.key === "default"`.
export function useLastSessionRestore(params: {
  activeSessionId: string | null;
  sessions: readonly { id: string }[];
  sessionsLoaded: boolean;
  /** Opens instead of the last session, when it exists. */
  firstId?: string;
  onRestore?: () => void;
}): void {
  const { activeSessionId, sessions, sessionsLoaded, firstId, onRestore } = params;
  const navigate = useNavigate();
  const location = useLocation();
  const restored = useRef(onRestore);
  useEffect(() => {
    restored.current = onRestore;
  });

  useEffect(() => {
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler
    if (activeSessionId) safeSetItem(LAST_SESSION_KEY, activeSessionId);
  }, [activeSessionId]);

  useEffect(() => {
    /* eslint-disable react-you-might-not-need-an-effect/no-event-handler */
    if (location.key !== "default" || activeSessionId || location.pathname !== "/" || !sessionsLoaded) {
      return;
    }
    /* eslint-enable react-you-might-not-need-an-effect/no-event-handler */
    const saved = firstId ?? safeGetItem(LAST_SESSION_KEY);
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler
    if (!saved) return;
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-pass-data-to-parent
    if (sessions.some((s) => s.id === saved)) {
      navigate(`/session/${encodeURIComponent(saved)}`, { replace: true });
      restored.current?.();
    } else {
      safeRemoveItem(LAST_SESSION_KEY);
    }
  }, [location.key, location.pathname, activeSessionId, sessionsLoaded, sessions, firstId, navigate]);
}
