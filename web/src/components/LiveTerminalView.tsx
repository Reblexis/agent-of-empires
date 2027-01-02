import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { useLiveTerminal } from "../hooks/useLiveTerminal";
import { useMobileKeyboard } from "../hooks/useMobileKeyboard";
import { MobileTerminalToolbar } from "./MobileTerminalToolbar";
import { TerminalComposeSheet } from "./TerminalComposeSheet";
import { addToComposeDraft } from "../lib/composeDrafts";
import { SentRowView } from "./SentMarker";
import { useWaiting } from "../hooks/useWaiting";
import { submissionId } from "../hooks/useFollowUps";
import { useServerDown } from "../lib/connectionState";
import { enqueue } from "../lib/waitingQueue";
import { waitingRow } from "../lib/waitingRow";
import { MobileLiveTerminal } from "./MobileLiveTerminal";
import { KeyboardFab } from "./KeyboardFab";
import { ArrowJoystick } from "./ArrowJoystick";
import { useWebSettings } from "../hooks/useWebSettings";
import { invalidateRetainedImeContext } from "../lib/mobileKeyboardProxy";
import { TerminalConnectionBanners } from "./TerminalConnectionBanners";
import { ensureSession, ensureTerminal, isStartRefusal, NO_ANSWER, pasteImage } from "../lib/api";
import { armClipboardWrite, writeClipboard } from "../lib/clipboard";
import type { ArmedClipboardWrite } from "../lib/clipboard";
import type { SessionResponse } from "../lib/types";
import { reportError } from "../lib/toastBus";
import {
  FOCUS_TERMINAL_EVENT,
  consumePendingTerminalFocus,
  setPendingTerminalFocus,
  type FocusTerminalDetail,
} from "../lib/terminalFocus";
import { isSessionActive } from "../lib/session";
import { onScreensRestored, recallFittingScreen, recallWhole, restoredCount } from "../lib/screenCache";
import { recallReadingRow } from "../lib/liveScrollMemory";

interface Props {
  session: SessionResponse;
  active?: boolean;
  /** Which tmux surface this view renders. */
  surface?: "agent" | "paired-host" | "paired-container";
  /** Paired-terminal instance index for the tabbed terminal groups (#2437).
   *  Ignored for the agent surface; 0 is the primary paired shell. */
  terminalIndex?: number;
}

/** How long until a session that could not be reached is asked for again. */
const ENSURE_RETRY_MS = 3_000;

const SURFACES = {
  agent: { wsPath: "live-ws", focusTarget: "agent" as const, dataTerm: "agent" },
  "paired-host": { wsPath: "terminal/live-ws", focusTarget: "paired" as const, dataTerm: "paired" },
  "paired-container": {
    wsPath: "container-terminal/live-ws",
    focusTarget: "paired" as const,
    dataTerm: "paired",
  },
};

/** Touch-device agent terminal: chrome around the capture-snapshot live pane (MobileLiveTerminal). */
function LoadingRing() {
  return (
    <span
      aria-hidden="true"
      className="h-6 w-6 rounded-full border-2 border-surface-700 border-t-brand-500 motion-safe:animate-spin"
    />
  );
}

/** Columns an agent's input box keeps free at its right edge, which decides where typing wraps (measured on
 *  Claude Code 2.1 and Codex 0.162 with their inline renderers). */
const AGENT_WRAP_MARGIN: Record<string, number> = { claude: 2, codex: 1 };

export function LiveTerminalView({ session, active = true, surface = "agent", terminalIndex = 0 }: Props) {
  const base = SURFACES[surface];
  const { focusTarget, dataTerm } = base;
  // Paired terminals carry their instance index as a query param so the
  // server attaches the right tmux session; the agent surface ignores it.
  const wsPath = surface === "agent" ? base.wsPath : `${base.wsPath}?index=${terminalIndex}`;
  // Touch-only chrome (the soft-keyboard toolbar and its toggle FAB) is pointless with a physical keyboard, so it
  // stays off fine-pointer devices now that this view also renders on desktop.
  const coarse = useIsCoarsePointer();
  const [ensureState, setEnsureState] = useState<"pending" | "ready" | "error">("pending");
  const [ensureWarning, setEnsureWarning] = useState<string | null>(null);
  const [ensureError, setEnsureError] = useState<string | null>(null);
  // An archived or trashed session stays refused until unarchived or restored, so Retry is pointless.
  const [ensureRetryable, setEnsureRetryable] = useState(true);
  // The server was not reached at all: the remembered screen stays and the start is tried again.
  const [unreached, setUnreached] = useState(0);
  const clipboardArmRef = useRef<ArmedClipboardWrite | null>(null);
  const receiveAgentClipboard = useCallback((text: string) => {
    const armed = clipboardArmRef.current;
    clipboardArmRef.current = null;
    if (!armed?.resolve(text)) void writeClipboard(text);
  }, []);
  const armAgentClipboard = useCallback(() => {
    clipboardArmRef.current?.cancel();
    clipboardArmRef.current = armClipboardWrite();
  }, []);
  useEffect(
    () => () => {
      clipboardArmRef.current?.cancel();
      clipboardArmRef.current = null;
    },
    [],
  );
  const live = useLiveTerminal(ensureState === "ready" ? session.id : null, wsPath, receiveAgentClipboard);
  // Where the reader left this pane last time (null: live tail), recalled once: the pane remounts on every switch.
  const scrollMemoryKey = `${surface}:${terminalIndex}:${session.id}`;
  const [initialReadingRow] = useState(() => recallReadingRow(scrollMemoryKey));
  // The viewport hook supplies the iOS-regular-Safari bottom inset and the occlusion-based keyboardOpen used to
  // gate the pane's sizing latch (occlusion is what shrinks the container, whichever element is focused).
  const { keyboardHeight, keyboardOpen } = useMobileKeyboard();
  const [inputFocused, setInputFocused] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [ctrlActive, setCtrlActive] = useState(false);
  const ctrlActiveRef = useRef(false);
  const clearCtrl = useCallback(() => setCtrlActive(false), []);
  useEffect(() => {
    ctrlActiveRef.current = ctrlActive;
  }, [ctrlActive]);
  const [composeOpen, setComposeOpen] = useState(false);

  const lastUndeliveredToastRef = useRef(0);
  // Throttled, so a held repeat key does not stack toasts.
  const reportUndelivered = useCallback(() => {
    const now = Date.now();
    if (now - lastUndeliveredToastRef.current < 2000) return;
    lastUndeliveredToastRef.current = now;
    reportError("Not sent: terminal input queue is full.");
  }, []);
  const { sendData, sendPaste } = live;
  // Explicit sends (toolbar, paste, compose) report a drop; typed keys stay quiet.
  const sendDataOrReport = useCallback(
    (data: string) => {
      const ok = sendData(data);
      if (!ok) reportUndelivered();
      return ok;
    },
    [sendData, reportUndelivered],
  );
  const sendPasteOrReport = useCallback(
    (text: string, submit: boolean) => {
      const ok = sendPaste(text, submit);
      if (!ok) reportUndelivered();
      return ok;
    },
    [sendPaste, reportUndelivered],
  );
  // Out of band like the toolbar keys, so the retained IME syllable stops shadowing the line.
  const sendArrow = useCallback(
    (sequence: string) => {
      invalidateRetainedImeContext(inputRef.current);
      sendDataOrReport(sequence);
    },
    [sendDataOrReport],
  );
  const serverDown = useServerDown();
  const draftKey = `${session.id}:${surface}:${terminalIndex}`;
  // Only an agent takes whole messages; a paired shell has no queue on the server.
  const queues = surface === "agent";
  const offline = !live.state.connected && (serverDown || live.state.disconnectedLong || unreached > 0);
  const waiting = useWaiting(offline);
  const waitingHere = queues ? waiting.shown.filter((r) => r.kind === "terminal" && r.session_id === session.id) : [];
  const { reaches } = live;
  const submitCompose = useCallback(
    (text: string, submit: boolean) => {
      invalidateRetainedImeContext(inputRef.current);
      if (!queues || !submit || reaches()) return sendPasteOrReport(text, submit);
      const kept = enqueue({ id: submissionId(), kind: "terminal", session_id: session.id, text });
      if (!kept) reportError("Not sent: this device has no room to keep it.");
      return kept;
    },
    [queues, reaches, sendPasteOrReport, session.id],
  );
  const { settings: webSettings } = useWebSettings();
  const openCompose = useCallback(() => flushSync(() => setComposeOpen(true)), []);
  const closeCompose = useCallback((refocusTerminal: boolean) => {
    // Focus first, inside the tap, so iOS keeps the keyboard up for the terminal.
    if (refocusTerminal) inputRef.current?.focus();
    setComposeOpen(false);
  }, []);

  // A key pressed without a connection has no screen to go to: writing goes on in the compose box.
  const composeInstead = useCallback(
    (text: string) => {
      // eslint-disable-next-line no-control-regex
      if (!queues || !offline || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return false;
      addToComposeDraft(draftKey, text);
      openCompose();
      return true;
    },
    [queues, offline, draftKey, openCompose],
  );
  const typeKeys = useCallback(
    (data: string) => {
      if (composeInstead(data)) return false;
      return !offline && sendData(data);
    },
    [composeInstead, offline, sendData],
  );
  const pasteText = useCallback(
    (text: string, submit: boolean) => composeInstead(text) || sendPasteOrReport(text, submit),
    [composeInstead, sendPasteOrReport],
  );

  const [trackedSessionId, setTrackedSessionId] = useState(session.id);
  if (session.id !== trackedSessionId) {
    setTrackedSessionId(session.id);
    setComposeOpen(false);
    setEnsureState("pending");
    setEnsureWarning(null);
    setEnsureError(null);
    setUnreached(0);
  }
  const lastEnsuredSessionIdRef = useRef<string | null>(null);

  const uploadPastedImage = useCallback((file: File) => pasteImage(session.id, file), [session.id]);

  const focusSelf = useCallback(() => {
    const ta = inputRef.current;
    if (ta) {
      ta.focus();
      return true;
    }
    return false;
  }, []);

  // A refused ensure re-runs once the session is unarchived or restored.
  const shelved = !!session.archived_at || !!session.trashed_at;
  useEffect(() => {
    if (lastEnsuredSessionIdRef.current === session.id) {
      if (consumePendingTerminalFocus(focusTarget)) focusSelf();
      return;
    }
    const controller = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    const ensure =
      surface === "agent"
        ? ensureSession(session.id, controller.signal)
        : ensureTerminal(session.id, terminalIndex, surface === "paired-container");
    ensure.then((res) => {
      if (controller.signal.aborted) return;
      if (res.ok) {
        lastEnsuredSessionIdRef.current = session.id;
        setUnreached(0);
        setEnsureWarning(res.message ?? null);
        setEnsureState("ready");
      } else if (res.error === NO_ANSWER) {
        again = setTimeout(() => setUnreached((n) => n + 1), unreached === 0 ? 0 : ENSURE_RETRY_MS);
      } else {
        setEnsureState("error");
        setEnsureError(res.message ?? "Could not start session.");
        setEnsureRetryable(!isStartRefusal(res.error));
      }
    });
    return () => {
      clearTimeout(again);
      controller.abort();
    };
  }, [session.id, shelved, focusSelf, surface, focusTarget, terminalIndex, unreached]);

  // Drain a pending focus latch once the pane is mounted.
  useEffect(() => {
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler
    if (ensureState !== "ready") return;
    if (consumePendingTerminalFocus(focusTarget)) focusSelf();
  }, [ensureState, focusSelf, focusTarget]);

  // The desktop window you are using takes the pane's size: when this terminal shows in it, and whenever the window
  // comes to the front (docs/guides/web/terminal.md, "Multiple devices"). A phone takes it only by being used.
  const claimSize = live.claimSize;
  const sizeLinkUp = live.state.connected;
  useEffect(() => {
    if (coarse || !active || !sizeLinkUp) return;
    if (document.hasFocus()) claimSize();
    window.addEventListener("focus", claimSize);
    return () => window.removeEventListener("focus", claimSize);
  }, [coarse, active, sizeLinkUp, claimSize]);

  // Cmd+` shortcut focuses this terminal when it is the dispatched target.
  useEffect(() => {
    const onFocusEvent = (e: Event) => {
      const detail = (e as CustomEvent<FocusTerminalDetail>).detail;
      if (detail?.target !== focusTarget) return;
      if (!focusSelf()) setPendingTerminalFocus(focusTarget);
    };
    window.addEventListener(FOCUS_TERMINAL_EVENT, onFocusEvent);
    return () => window.removeEventListener(FOCUS_TERMINAL_EVENT, onFocusEvent);
  }, [focusSelf, focusTarget]);

  const retryEnsure = useCallback(() => {
    setEnsureState((prev) => {
      if (prev === "pending") return prev;
      setEnsureError(null);
      const controller = new AbortController();
      const ensure =
        surface === "agent"
          ? ensureSession(session.id, controller.signal)
          : ensureTerminal(session.id, terminalIndex, surface === "paired-container");
      ensure.then((res) => {
        if (controller.signal.aborted) return;
        if (res.ok) {
          lastEnsuredSessionIdRef.current = session.id;
          setEnsureWarning(res.message ?? null);
          setEnsureState("ready");
        } else {
          setEnsureState("error");
          setEnsureError(res.message ?? "Could not start session.");
          setEnsureRetryable(!isStartRefusal(res.error));
        }
      });
      return "pending";
    });
  }, [session.id, surface, terminalIndex]);

  // Stop then Start leaves a dead pane's closed socket behind. Latch the Start edge until the 4001 close
  // arrives (either order), consume it once so a crash-looping agent cannot retrigger it, and drop it
  // once a healthy replacement socket connects, so a later exit is not auto-restarted. The old socket may still be
  // open when Start lands, so only a false to true edge clears it.
  const prevStatusRef = useRef({ id: session.id, status: session.status });
  const startedRef = useRef(false);
  const wasConnectedRef = useRef(false);
  const sessionActive = isSessionActive(session.status);
  const { paneDead, connected } = live.state;
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = { id: session.id, status: session.status };
    if (prev.id !== session.id) startedRef.current = false;
    else if (prev.status === "Stopped" && sessionActive) startedRef.current = true;
    if (connected && !wasConnectedRef.current) startedRef.current = false;
    wasConnectedRef.current = connected;
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler
    if (surface === "agent" && paneDead && startedRef.current) {
      startedRef.current = false;
      retryEnsure();
    }
  }, [session.id, session.status, sessionActive, paneDead, connected, surface, retryEnsure]);

  // Focus/blur MUST be first in the handler so iOS keeps the user-gesture
  // chain and actually shows the keyboard.
  const toggleKeyboard = useCallback(() => {
    const ta = inputRef.current;
    if (!ta) return;
    if (inputFocused) ta.blur();
    else ta.focus();
  }, [inputFocused]);

  // Until the live stream has a frame (while the session is ensured, and for the render after it is ready), a
  // screen this page remembers (or the sidebar prefetched) stands in. A frameless render in between collapses the
  // pane to one empty screen: the content flashes away and the browser resets the scroll position.
  const restored = useSyncExternalStore(onScreensRestored, restoredCount);
  const noFrame = !live.state.frame;
  const lastSeen = useMemo(
    () => (restored >= 0 && offline && noFrame ? recallWhole(session.id, wsPath) : undefined),
    [restored, offline, noFrame, session.id, wsPath],
  );
  const remembered = noFrame ? (lastSeen ?? recallFittingScreen(session.id, wsPath)) : undefined;
  if (ensureState === "pending" && !remembered && !offline) {
    return (
      <div
        role="status"
        aria-label="Loading session"
        className="flex-1 flex flex-col items-center justify-center gap-3 bg-surface-950 text-text-dim"
      >
        <LoadingRing />
        <span className="text-xs">Starting session...</span>
      </div>
    );
  }

  if (ensureState === "error") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center bg-surface-950 gap-2 px-4 text-center">
        <span className="text-xs text-status-error max-w-md break-words">
          {ensureError ?? "Could not start session."}
        </span>
        {ensureRetryable && (
          <button
            onClick={retryEnsure}
            className="text-xs text-brand-500 hover:text-brand-400 cursor-pointer underline"
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  // Keyboard-open lift only.
  const rootStyle = keyboardHeight > 0 ? { paddingBottom: keyboardHeight } : undefined;

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden relative"
      style={rootStyle}
      data-term={dataTerm}
      data-pane-focused={inputFocused || undefined}
      onPointerDownCapture={claimSize}
    >
      {/* Frame the pane like the TUI does: a faint always-on border marks the box edges and brightens to the teal
         `terminal-active` color when this pane is selected (its input has focus), so on a multi-pane desktop it
         is obvious which box keystrokes go to. */}
      <div
        aria-hidden="true"
        data-pane-frame
        className={`pointer-events-none absolute inset-0 z-10 ring-inset transition-shadow ${
          coarse ? "" : `ring-1 ${inputFocused ? "ring-terminal-active" : "ring-surface-700/40"}`
        }`}
      />

      <TerminalConnectionBanners
        connected={live.state.connected}
        reconnecting={live.state.reconnecting}
        disconnectedLong={live.state.disconnectedLong}
        gaveUp={live.state.gaveUp}
        onRetry={live.manualReconnect}
        paneDead={live.state.paneDead}
        onRestart={retryEnsure}
      />

      {ensureWarning && (
        <div className="absolute left-0 right-0 top-12 z-20 flex justify-center px-3 pointer-events-none">
          <span className="text-xs text-status-warning bg-surface-900/90 border border-surface-700/60 rounded-full px-4 py-2 max-w-md break-words text-center">
            {ensureWarning}
          </span>
        </div>
      )}

      <div
        className="flex-1 overflow-hidden bg-[var(--term-bg)] relative"
        // Click-to-type, like every terminal.
        onClick={() => {
          if (coarse) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          focusSelf();
        }}
      >
        {/* Until the live screen arrives the loading animation covers the pane: an older picture of the session is
           never shown. The remembered screen stays laid out underneath so the reading position holds. */}
        {!live.state.frame && !live.state.paneDead && !live.state.gaveUp && !offline && (
          <div
            role="status"
            aria-label="Loading session"
            className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center bg-[var(--term-bg)] text-text-dim"
          >
            <LoadingRing />
          </div>
        )}
        {offline && !live.state.frame && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-[5] flex justify-center p-2">
            <span
              role="status"
              className="rounded-full border border-surface-700/60 bg-surface-900/90 px-3 py-1 text-xs text-text-secondary"
            >
              {remembered ? "Last seen, not live" : "No connection, and nothing of this session is on this device"}
            </span>
          </div>
        )}
        <MobileLiveTerminal
          frame={live.state.frame ?? remembered ?? null}
          liveStats={live.state.stats}
          transport={live.state.transport}
          armAgentClipboard={armAgentClipboard}
          connected={live.state.connected}
          active={active}
          reading={live.state.reading}
          sendResize={live.sendResize}
          setWindow={live.setWindow}
          setCadence={live.setCadence}
          enterReading={live.enterReading}
          returnToLive={live.returnToLive}
          sendData={typeKeys}
          inputSeq={live.inputSeq}
          sendPaste={pasteText}
          uploadPastedImage={uploadPastedImage}
          forwardWheel={live.forwardWheel}
          forwardButton={live.forwardButton}
          ctrlActiveRef={ctrlActiveRef}
          clearCtrl={clearCtrl}
          inputRef={inputRef}
          onInputFocusChange={setInputFocused}
          bottomAlign={surface === "agent"}
          keyboardOpen={keyboardOpen}
          scrollMemoryKey={scrollMemoryKey}
          keepPaneColumns={surface === "agent"}
          initialReadingRow={initialReadingRow}
          predictEcho={live.state.connected}
          echoWrapMargin={surface === "agent" ? (AGENT_WRAP_MARGIN[session.tool] ?? null) : undefined}
        />
      </div>

      {waitingHere.length > 0 && (
        <div className="max-h-[30vh] shrink-0 overflow-y-auto border-t border-surface-700/60 bg-surface-900 px-3">
          {waitingHere.map((r) => (
            <SentRowView
              key={r.id}
              row={waitingRow(r, (back) => {
                addToComposeDraft(draftKey, back.text);
                openCompose();
              })}
            />
          ))}
        </div>
      )}
      {queues && offline && !composeOpen && (
        <div className="shrink-0 border-t border-surface-700/60 bg-surface-900 p-2">
          <button
            type="button"
            onClick={openCompose}
            className="h-11 w-full cursor-pointer rounded-md border border-surface-700 bg-surface-950 px-3 text-left text-sm text-text-dim"
          >
            Write a message, it goes out with the next connection
          </button>
        </div>
      )}

      {coarse && live.state.connected && (
        <MobileTerminalToolbar
          keys={webSettings.mobileToolbarKeys}
          sendData={sendDataOrReport}
          sendPaste={sendPasteOrReport}
          onCompose={openCompose}
          inputElRef={inputRef}
          keyboardOpen={inputFocused}
          compact={!keyboardOpen}
          ctrlActive={ctrlActive}
          onCtrlToggle={() => setCtrlActive((v) => !v)}
          onCtrlClear={clearCtrl}
        >
          {webSettings.showArrowJoystick && <ArrowJoystick onArrow={sendArrow} />}
          <KeyboardFab keyboardOpen={inputFocused} onToggle={toggleKeyboard} />
        </MobileTerminalToolbar>
      )}

      {composeOpen && (
        <TerminalComposeSheet
          draftKey={draftKey}
          offline={offline}
          bottomInset={keyboardHeight}
          onSubmit={submitCompose}
          onClose={closeCompose}
          uploadImage={uploadPastedImage}
        />
      )}
    </div>
  );
}
