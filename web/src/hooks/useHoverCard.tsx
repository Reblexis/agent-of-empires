import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The card a task shows on hover, on devices that hover: mounted only after the pointer rests 300 ms on the row, so
 * the list stays light and moving down it does not flash cards. Drawn under the row, inside the pane's width.
 */
export function useHoverCard(body: (() => ReactNode) | null) {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handlers = {
    onMouseEnter: () => {
      if (!body) return;
      if (typeof window.matchMedia === "function" && !window.matchMedia("(hover: hover)").matches) return;
      timer.current = setTimeout(() => setShown(true), 300);
    },
    onMouseLeave: () => {
      if (timer.current) clearTimeout(timer.current);
      setShown(false);
    },
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const card = shown ? (
    <span
      data-testid="task-hover-card"
      aria-hidden
      className="pointer-events-none absolute left-5 right-1 top-full z-30 mt-1 block animate-fade-in rounded-lg border border-surface-700 bg-surface-850 px-3 py-2.5 text-left shadow-xl shadow-black/40"
    >
      {body?.()}
    </span>
  ) : null;
  return { handlers, card };
}
