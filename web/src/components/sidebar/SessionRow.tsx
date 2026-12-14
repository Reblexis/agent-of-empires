import { memo, useRef, useState, type ReactNode } from "react";
import { Ellipsis, Pin, X } from "lucide-react";
import type { SessionResponse, Workspace } from "../../lib/types";
import { renameSession } from "../../lib/api";
import { sessionRowChromeClass } from "../../lib/sessionRowChrome";
import { useSessionColorsEnabled } from "../../lib/sessionColors";
import { useSidebarCompact } from "../../lib/sidebarCompact";
import { titleInCard } from "../../lib/sessionTask";
import { sessionsSignal, signalColor, signalShowsPriority, workspaceSignal } from "../../lib/sessionSignal";
import type { OptimisticTriage } from "../../lib/sidebarOptimistic";
import { reportError, reportInfo } from "../../lib/toastBus";
import { StatusGlyph } from "../StatusGlyph";
import { useContextMenu } from "../useContextMenu";
import { RowSubRows, RowTrailingBadges } from "./RowBadges";
import { SessionActionsMenu, type SessionActionHandlers, type SessionMenuState } from "./SessionActions";
import { useSessionRowModel } from "./useSessionRowModel";
import type { RowActivate, RowBulkApi } from "./types";
import { useLongPress } from "./useLongPress";
import { prefetchScreen } from "../../lib/screenCache";

const SIGNAL_TITLE = {
  answer: "Needs your answer",
  info: "Information for you",
  done: "Task complete",
  unset: "Stopped without saying where it stands",
  waiting: "Needs your answer when its task is on",
} as const;

export interface SessionRowProps extends SessionActionHandlers {
  workspace: Workspace;
  isActive: boolean;
  isSelected: boolean;
  onActivate: RowActivate;
  readOnly?: boolean;
  indented?: boolean;
  /** By-task axis: a subsession row, drawn one level under its parent. */
  isSubsession?: boolean;
  /** By-task axis: this parent's subsessions and the toggle that hides them. */
  subsessions?: { count: number; hidden: boolean; onToggle: () => void };
  /** By-task cards: the row sits in a card for `task` (null in the No task card). Its title wraps to two lines and
   *  drops the task number it starts with; the branch tag is left out. */
  inCard?: { task: number | null };
  /** By-task cards: what the card shows above its main session's own line, inside the row's link. */
  cardTop?: ReactNode;
  /** The sessions the dot speaks for, when not the row's own (a parent with hidden subsessions). */
  signalSessions?: SessionResponse[];
  optimistic: OptimisticTriage;
  bulkApi: RowBulkApi;
}

export const SessionRow = memo(function SessionRow(props: SessionRowProps) {
  const { workspace, isActive, isSelected, onActivate, readOnly, indented, bulkApi } = props;
  const sessionColorsEnabled = useSessionColorsEnabled();
  const compact = useSidebarCompact();
  const { model, setNotify, setColor } = useSessionRowModel(workspace, props.optimistic, isActive);
  const { label, sessionId, isDeleting, navigationSession } = model;
  const signal = props.signalSessions ? sessionsSignal(props.signalSessions) : workspaceSignal(workspace);
  // Open For you items of the row's sessions (docs/guides/session-for-you.md).
  const forYou = (props.signalSessions ?? workspace.sessions).reduce((n, s) => n + (s.for_you ?? 0), 0);

  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(label);
  const renameRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLAnchorElement>(null);

  const openedAtRef = useRef(0);
  const { menu, menuRef, openMenu, closeMenu } = useContextMenu<SessionMenuState>(openedAtRef);
  const openMenuAt = (x: number, y: number) => openMenu({ x, y, scope: bulkApi.prepareScope(workspace) });
  const longPress = useLongPress(!!sessionId && !isDeleting, (x, y) => {
    openedAtRef.current = Date.now();
    openMenuAt(x, y);
  });

  const commitRename = async () => {
    setRenaming(false);
    const trimmed = renameValue.trim();
    // Compared with the title, not the label, so accepting a branch-prefilled value still sets a title.
    if (!trimmed || trimmed === model.sessionTitle || !sessionId) return;
    const result = await renameSession(sessionId, trimmed);
    if (result.ok) {
      // The title persisted; a tmux rekey warning is informational.
      result.warnings?.forEach((warning) => reportInfo(warning));
    } else {
      reportError(result.message ?? "Could not rename this session. Please try again.");
    }
  };

  const startRename = () => {
    closeMenu();
    if (renaming) return;
    setRenameValue(model.sessionTitle || label);
    setRenaming(true);
    requestAnimationFrame(() => renameRef.current?.select());
  };

  if (renaming) {
    return (
      <div className={`py-1 ${indented ? "pl-6 pr-3" : "px-3"}`}>
        <input
          ref={renameRef}
          type="text"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setRenaming(false);
          }}
          data-testid="sidebar-rename-input"
          className="w-full bg-surface-900 border border-brand-600 rounded px-2 py-1 text-[13px] md:text-[14px] font-mono text-text-primary focus:outline-none"
        />
      </div>
    );
  }

  // The state the agent set decides the highlight, nothing else (docs/guides/session-priority.md).
  // Blue marks an answer or information not yet visited; the dot keeps its color after the visit.
  const tone = !signal
    ? null
    : signal.signal === "answer" || signal.signal === "info" || signal.signal === "waiting"
      ? model.effectiveUnread
        ? "info"
        : null
      : signal.signal;
  const labelTone =
    tone === "info"
      ? "text-status-unread font-semibold"
      : tone === "done"
        ? "text-text-dim"
        : tone === "unset"
          ? "text-[#facc15]"
          : isActive
            ? "text-text-primary"
            : "text-text-secondary";
  const closable = signal?.signal === "done" && !readOnly && !!props.onClose && !isDeleting;
  const navigationSessionId = navigationSession?.id ?? null;
  const sessionPath = navigationSessionId ? `/session/${encodeURIComponent(navigationSessionId)}` : "/";

  return (
    <>
      <a
        ref={rowRef}
        href={sessionPath}
        tabIndex={isDeleting ? -1 : undefined}
        aria-disabled={isDeleting || undefined}
        aria-current={isActive && sessionPath === window.location.pathname ? "page" : undefined}
        data-active-session-row={isActive || undefined}
        data-testid="sidebar-session-row"
        title={label}
        draggable={false}
        onKeyDown={(e) => {
          if (
            (e.key !== "ArrowDown" && e.key !== "ArrowUp") ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey ||
            e.target !== e.currentTarget
          ) {
            return;
          }
          const sidebar = e.currentTarget.closest<HTMLElement>('[role="navigation"][aria-label="Sessions sidebar"]');
          if (!sidebar) return;
          const rows = Array.from(
            sidebar.querySelectorAll<HTMLAnchorElement>(
              '[data-testid="sidebar-session-row"]:not([aria-disabled="true"])',
            ),
          ).filter((row) => row.getClientRects().length > 0);
          const index = rows.indexOf(e.currentTarget);
          if (index === -1) return;
          e.preventDefault();
          rows[index + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        }}
        onClick={(e) => {
          // Middle-click and Alt+click keep the browser's href behavior.
          if (e.button !== 0 || e.altKey) return;
          e.preventDefault();
          if (isDeleting || longPress.fired.current) return;
          onActivate(workspace.id, e, navigationSessionId);
        }}
        // Fetch the screens this row would open, so a click draws them at once (docs/guides/web/terminal.md,
        // "Switching sessions").
        onMouseEnter={() => {
          if (isActive) return;
          for (const s of workspace.sessions) {
            if (s.view === "structured" || ["Stopped", "Deleting", "Creating"].includes(s.status)) continue;
            void prefetchScreen(s.id);
          }
        }}
        onContextMenu={(e) => {
          if (isDeleting) return;
          e.preventDefault();
          openMenuAt(e.clientX, e.clientY);
        }}
        {...longPress.handlers}
        data-selected={isSelected || undefined}
        className={`group/row relative block w-full text-left ${props.cardTop ? "" : "py-2"} cursor-pointer select-none [-webkit-touch-callout:none] transition-colors duration-75 ${
          props.inCard ? "rounded-md" : compact ? (indented ? "pl-3 pr-1" : "px-2") : indented ? "pl-6 pr-3" : "px-3"
        } ${
          props.inCard && isActive
            ? "bg-brand-400/15 ring-1 ring-inset ring-brand-400/50"
            : sessionRowChromeClass(isActive, isSelected)
        } ${isDeleting ? "opacity-50 pointer-events-none" : ""} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500`}
      >
        {isSelected && <span className="sr-only">Selected</span>}
        {props.cardTop}
        {props.inCard && (
          <button
            type="button"
            aria-label={`Session actions for ${label}`}
            className="absolute z-10 right-0 bottom-0 flex size-6 items-center justify-center rounded bg-surface-800 text-text-secondary opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              openMenuAt(r.right, r.bottom);
            }}
          >
            <Ellipsis size={15} />
          </button>
        )}
        {/* Under a task row the row is the task's (docs/guides/session-tasks.md): the session's own line is not repeated. */}
        <div
          hidden={!!props.cardTop}
          className={`flex items-center gap-2 ${props.isSubsession && !props.inCard ? "pl-5" : ""}`}
        >
          {props.isSubsession && !props.inCard && (
            <span aria-hidden="true" data-testid="sidebar-subsession-mark" className="shrink-0 text-text-dim">
              └
            </span>
          )}
          {props.inCard && !props.cardTop && !props.subsessions && (
            <span className="flex w-[30px] shrink-0 justify-center">
              <span
                data-tree-marker=""
                className={`size-2 rounded-full ${isActive ? "bg-brand-400" : "bg-text-dim"}`}
              />
            </span>
          )}
          {props.subsessions && !props.cardTop && (
            <button
              type="button"
              data-testid="sidebar-subsessions-toggle"
              data-tree-marker=""
              aria-expanded={!props.subsessions.hidden}
              aria-label={`${props.subsessions.hidden ? "Show" : "Hide"} ${props.subsessions.count} subsession${props.subsessions.count === 1 ? "" : "s"}`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.subsessions?.onToggle();
              }}
              className={`${props.inCard ? "w-[30px]" : "-ml-1"} shrink-0 cursor-pointer rounded px-1 text-[11px] text-text-dim hover:bg-surface-800 hover:text-text-primary`}
            >
              {props.subsessions.hidden ? `▸ ${props.subsessions.count}` : "▾"}
            </button>
          )}
          {signal ? (
            <span
              data-testid="sidebar-session-signal"
              data-signal={signal.signal}
              title={SIGNAL_TITLE[signal.signal]}
              aria-label={SIGNAL_TITLE[signal.signal]}
              className="text-sm shrink-0 leading-none font-mono"
              style={{ color: signalColor(signal) }}
            >
              ●
            </span>
          ) : (
            <span className={`text-sm shrink-0 leading-none font-mono ${model.textClass}`}>
              <StatusGlyph
                status={model.status}
                createdAt={model.createdAt}
                idleEnteredAt={model.idleEnteredAt}
                dormant={model.dormant}
              />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <span
              data-testid="sidebar-session-name"
              data-tone={tone}
              className={`flex items-center gap-1.5 text-[13px] md:text-[14px] ${labelTone} ${model.effectivePinned ? "font-semibold" : ""} ${model.effectiveArchived || model.effectiveSnoozed ? "italic opacity-70" : ""}`}
            >
              {sessionColorsEnabled && model.sessionColorDot && (
                <span
                  title={`Color: ${model.sessionColor}`}
                  aria-label={`Color: ${model.sessionColor}`}
                  data-testid="sidebar-session-color-dot"
                  data-color={model.sessionColor ?? undefined}
                  className={`shrink-0 inline-block h-2 w-2 rounded-full ${model.sessionColorDot}`}
                />
              )}
              {!compact && model.effectivePinned && (
                <span title="Pinned" aria-label="Pinned" className="shrink-0 inline-flex text-brand-400">
                  <Pin className="h-3 w-3 -rotate-45" />
                </span>
              )}
              {model.isFavorited && (
                <span title="Favorited" aria-label="Favorited" className="shrink-0 text-favorite">
                  ✦
                </span>
              )}
              {!compact && signal && signalShowsPriority(signal) && (
                <span
                  data-testid="sidebar-session-priority"
                  title={`Priority ${signal.priority}`}
                  aria-label={`Priority ${signal.priority}`}
                  className="inline-flex shrink-0 items-center justify-center rounded bg-surface-800/60 px-1 min-w-[1.25rem] text-[10px] font-mono font-semibold tabular-nums"
                  style={{ color: signalColor(signal) }}
                >
                  {signal.priority}
                </span>
              )}
              <span
                className={
                  props.inCard
                    ? "line-clamp-2 min-w-0 break-words font-medium text-[13px] leading-[18px] min-[1440px]:text-sm max-[660px]:text-sm"
                    : "truncate"
                }
                title={label}
                data-testid={props.inCard ? "sidebar-session-card-title" : undefined}
              >
                {props.inCard ? titleInCard(label, props.inCard.task) : label}
              </span>
              {forYou > 0 && (
                <span
                  data-testid="sidebar-session-for-you"
                  title={`For you: ${forYou}`}
                  aria-label={`For you: ${forYou}`}
                  className="ml-auto shrink-0 rounded-full bg-brand-600/20 px-1.5 font-mono text-[10px] text-brand-400"
                >
                  {forYou}
                </span>
              )}
              {!compact && !props.inCard && <RowTrailingBadges workspace={workspace} model={model} />}
            </span>
            {!compact && <RowSubRows first={model.firstSession} />}
          </div>
          {closable && (
            <button
              type="button"
              data-testid="sidebar-session-close"
              title="Close session"
              aria-label="Close session"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.onClose?.(workspace.sessions.map((s) => s.id));
              }}
              className="shrink-0 cursor-pointer rounded p-1 text-text-dim hover:bg-surface-800 hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </a>
      <SessionActionsMenu
        menu={menu}
        menuRef={menuRef}
        closeMenu={closeMenu}
        returnFocusTo={rowRef}
        workspace={workspace}
        model={model}
        setNotify={setNotify}
        setColor={setColor}
        readOnly={readOnly}
        handlers={props}
        onRename={startRename}
        bulkApi={bulkApi}
      />
    </>
  );
});
