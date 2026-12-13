import { useLayoutEffect, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/**
 * The card a task shows on hover, on devices that hover: mounted only after the pointer rests 300 ms on the row, so
 * the list stays light and moving down it does not flash cards. Drawn under the row, inside the pane's width.
 */
export function useHoverCard(body: (() => ReactNode) | null, anchor?: RefObject<HTMLAnchorElement | null>) {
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
  const dismiss = handlers.onMouseLeave;
  useEffect(() => {
    if (!shown) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (timer.current) clearTimeout(timer.current);
        setShown(false);
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [shown]);

  const preview = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const card = preview.current;
    const link = anchor?.current;
    if (!shown || !card || !link || !card.offsetParent) return;
    const rect = link.getBoundingClientRect();
    const bottom = link.closest("article")?.getBoundingClientRect().bottom ?? window.innerHeight;
    const origin = card.offsetParent.getBoundingClientRect().top;
    const above = rect.bottom + card.offsetHeight + 8 > bottom;
    card.style.top = (above ? rect.top - card.offsetHeight - 8 : rect.bottom) - origin + "px";
  }, [shown, anchor]);
  const card = shown ? (
    <span
      ref={preview}
      data-testid="task-hover-card"
      aria-hidden
      className="pointer-events-none absolute left-5 right-1 top-full z-30 mt-1 block animate-fade-in rounded-lg border border-surface-700 bg-surface-850 px-3 py-2.5 text-left shadow-xl shadow-black/40"
    >
      {body?.()}
    </span>
  ) : null;
  return {
    handlers,
    card,
    dismiss,
    focus: () => {
      if (body) setShown(true);
    },
  };
}
