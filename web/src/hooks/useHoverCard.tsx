import { useLayoutEffect, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

// Returning from a preview or a child should not immediately start another preview.
export function restoreTaskFocus(link?: HTMLAnchorElement | null) {
  if (!link) return;
  link.dataset.restoring = "";
  link.focus({ preventScroll: true });
  delete link.dataset.restoring;
}

export function useHoverCard(body: (() => ReactNode) | null, anchor?: RefObject<HTMLAnchorElement | null>) {
  const [shown, setShown] = useState(false);
  const preview = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const dismiss = () => {
    cancel();
    setShown(false);
  };
  const schedule = () => {
    cancel();
    if (body && !shown) timer.current = setTimeout(() => setShown(true), 300);
  };
  const leave = () => {
    cancel();
    if (!anchor) setShown(false);
    else if (shown) timer.current = setTimeout(() => setShown(false), 250);
  };
  const handlers = {
    onMouseEnter: () => {
      if (typeof window.matchMedia === "function" && !window.matchMedia("(hover: hover)").matches) return;
      schedule();
    },
    onMouseLeave: () => {
      if (!preview.current?.contains(document.activeElement)) leave();
    },
  };
  useEffect(() => cancel, []);
  useLayoutEffect(() => {
    if (!shown) return;
    const link = anchor?.current;
    const card = preview.current;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (card?.contains(document.activeElement)) restoreTaskFocus(link);
      cancel();
      setShown(false);
    };
    window.addEventListener("keydown", escape, true);
    if (card && link && card.offsetParent) {
      const rect = link.getBoundingClientRect();
      const bounds = link.closest("article, [data-task-list]")?.getBoundingClientRect();
      const above = rect.top - Math.max(0, bounds?.top ?? 0);
      const below = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight) - rect.bottom;
      const up = below < card.offsetHeight + 8 && above > below;
      card.style.maxHeight = Math.max(96, (up ? above : below) - 8) + "px";
      const top = up ? rect.top - card.offsetHeight - 4 : rect.bottom + 4;
      card.style.top = top - card.offsetParent.getBoundingClientRect().top + "px";
    }
    return () => window.removeEventListener("keydown", escape, true);
  }, [shown, anchor]);
  const card = shown ? (
    <span
      ref={preview}
      data-testid="task-hover-card"
      aria-hidden={anchor ? undefined : true}
      onMouseEnter={cancel}
      onMouseLeave={handlers.onMouseLeave}
      onFocus={cancel}
      onBlur={leave}
      className={`${anchor ? "overflow-y-auto" : "pointer-events-none mt-1"} absolute left-5 right-1 top-full z-30 block animate-fade-in rounded-lg border border-surface-700 bg-surface-850 px-3 py-2.5 text-left shadow-xl shadow-black/40`}
    >
      {body?.()}
      {anchor && (
        <button
          type="button"
          className="sticky bottom-0 mt-2 block min-h-9 w-full cursor-pointer rounded-md border border-surface-700 bg-surface-850 px-3 text-left text-sm text-brand-400 hover:bg-surface-700"
          onClick={() => anchor.current?.click()}
        >
          Open details
        </button>
      )}
    </span>
  ) : null;
  return { handlers, card, dismiss, focus: schedule, leave };
}
