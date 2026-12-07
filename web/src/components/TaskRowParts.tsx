import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * A task's ring (docs/guides/session-tasks.md, "The list by task"): filled to its percent, a check when done, green
 * while a session on it or inside it runs, a red mark while one needs his answer. The sidebar and the Timeline share it.
 */
export function TaskRing({
  percent,
  done,
  running,
  needsYou,
}: {
  percent: number;
  done: boolean;
  running: boolean;
  needsYou: boolean;
}) {
  const r = 6.25;
  const around = 2 * Math.PI * r;
  const filled = Math.max(0, Math.min(100, percent));
  return (
    <span
      data-testid="task-ring"
      data-percent={filled}
      data-running={running || undefined}
      data-needs-you={(needsYou && !done) || undefined}
      aria-hidden
      className="relative mt-px h-4 w-4 shrink-0"
    >
      <svg width="16" height="16" viewBox="0 0 16 16">
        {done ? (
          <>
            <circle cx="8" cy="8" r="7" className="fill-status-running/20 stroke-status-running" strokeWidth="1.5" />
            <path
              d="M5.2 8.2l1.9 1.9 3.7-3.9"
              fill="none"
              className="stroke-status-running"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : (
          <>
            <circle cx="8" cy="8" r={r} fill="none" className="stroke-surface-700" strokeWidth="2" />
            {filled > 0 && (
              <circle
                cx="8"
                cy="8"
                r={r}
                fill="none"
                className={`${running ? "stroke-status-running" : "stroke-text-secondary"} transition-[stroke-dashoffset] duration-700 ease-out`}
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray={around}
                strokeDashoffset={around * (1 - filled / 100)}
                transform="rotate(-90 8 8)"
              />
            )}
            {running && filled === 0 && <circle cx="8" cy="8" r="2.2" className="fill-status-running" />}
          </>
        )}
      </svg>
      {needsYou && !done && (
        <span className="absolute -right-0.5 -top-0.5 h-[7px] w-[7px] rounded-full bg-status-error ring-2 ring-surface-900" />
      )}
    </span>
  );
}

/** The task on now: how much of its window is gone, and the time left, under its title. */
export function WindowBar({ share, left }: { share: number; left: string }) {
  const width = `${Math.round(Math.max(0, Math.min(1, share)) * 1000) / 10}%`;
  return (
    <span
      data-testid="task-window-bar"
      role="img"
      aria-label={left}
      className="mt-1.5 flex items-center gap-2 font-mono text-[11px] leading-[14px] text-brand-400"
    >
      <span className="h-[3px] flex-1 overflow-hidden rounded-sm bg-brand-400/15">
        <span
          className="block h-full rounded-sm bg-brand-400 transition-[width] duration-700 ease-out"
          style={{ width }}
        />
      </span>
      <span className="shrink-0">{left}</span>
    </span>
  );
}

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

/** A block that shows `body` as its hover card. */
export function HoverCardHost({
  body,
  testId,
  children,
}: {
  body: (() => ReactNode) | null;
  testId?: string;
  children: ReactNode;
}) {
  const { handlers, card } = useHoverCard(body);
  return (
    <span className="relative block" data-testid={testId} {...handlers}>
      {children}
      {card}
    </span>
  );
}

/** What the hover card says, the same in the sidebar and the Timeline. */
export function TaskCardBody({
  number,
  title,
  ring,
  progress,
  doneWhen,
  lines,
  more,
}: {
  number: number | null;
  title: string;
  ring: ReactNode;
  progress: string;
  doneWhen: string | null;
  lines: string[];
  /** The rest of its description, cut to three lines. */
  more?: string;
}) {
  return (
    <>
      <span className="block text-[13px] font-semibold leading-[18px] text-text-primary break-words">
        {number != null && <span className="mr-1.5 font-mono text-[11px] font-normal text-text-dim">{number}</span>}
        {title}
      </span>
      <span className="my-2 flex items-center gap-2 font-mono text-[11px] text-text-secondary">
        {ring}
        {progress}
      </span>
      {doneWhen && (
        <span className="line-clamp-2 text-xs leading-[17px] text-text-dim">
          <span className="text-text-secondary">Done when</span> {doneWhen}
        </span>
      )}
      {lines.length > 0 && (
        <span className="mt-2 block whitespace-pre-line font-mono text-[11px] leading-[17px] text-text-dim">
          {lines.join("\n")}
        </span>
      )}
      {more && <span className="mt-2 line-clamp-3 text-xs leading-[17px] text-text-dim">{more}</span>}
    </>
  );
}
