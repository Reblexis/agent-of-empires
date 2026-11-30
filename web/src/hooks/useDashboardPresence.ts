import { useEffect, useRef } from "react";
import { listen } from "./domEvents";

const PRESENCE_INTERVAL_MS = 10_000;

function isForeground(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Heartbeat of what this browser shows. Contract: docs/guides/activity-log.md. */
export function useDashboardPresence(sessionId: string | null = null): void {
  const session = useRef(sessionId);
  const reportNow = useRef<(() => void) | null>(null);
  useEffect(() => {
    let touched = Date.now();
    const touch = () => {
      touched = Date.now();
    };
    const inputs = ["keydown", "pointerdown", "pointermove", "touchstart", "wheel", "scroll"];
    for (const name of inputs) window.addEventListener(name, touch, { capture: true, passive: true });
    const report = (active: boolean, keepalive = false) => {
      void fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active, session: session.current, idleS: Math.floor((Date.now() - touched) / 1000) }),
        keepalive,
      }).catch(() => {});
    };
    const update = () => {
      const active = isForeground();
      report(active, !active);
    };
    const clear = () => report(false, true);

    reportNow.current = update;
    update();
    const interval = window.setInterval(update, PRESENCE_INTERVAL_MS);
    const stopUpdate = listen(update, [document, "visibilitychange"], [window, "focus"], [window, "pageshow"]);
    const stopClear = listen(clear, [window, "blur"], [window, "pagehide"]);

    return () => {
      window.clearInterval(interval);
      stopUpdate();
      stopClear();
      for (const name of inputs) window.removeEventListener(name, touch, { capture: true });
      reportNow.current = null;
      clear();
    };
  }, []);
  useEffect(() => {
    // Also runs on mount, where it repeats the first heartbeat.
    session.current = sessionId;
    reportNow.current?.();
  }, [sessionId]);
}
