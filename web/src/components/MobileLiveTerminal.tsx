import { columnsScale, MIN_DRAWN_FIT, paneFit } from "../lib/terminalPaneFit";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CSSProperties, RefObject } from "react";
import type { AnsiSegment } from "../lib/ansi";
import { computeRowLinks, LineParseCache, lineText, textWidth, wrapLine, type LinkSpan } from "../lib/liveTermLines";
import { cursorLineIndex, pointerPaneCell, unwrapPointer } from "../lib/liveMouse";
import type { LiveFrame, LiveStats } from "../hooks/useLiveTerminal";
import { useWebSettings } from "../hooks/useWebSettings";
import { useIsCoarsePointer } from "../hooks/useIsCoarsePointer";
import { useTerminalGestureBoundary } from "../hooks/useTerminalGestureBoundary";
import { useSelectionHold } from "../hooks/useSelectionHold";
import {
  anchoredScrollTop,
  recoveredScrollTop,
  type ScrollAnchor,
  FrameTimingProbe,
  mountedBlocks,
  scrollAnchor,
  type RowLayout,
} from "./live-terminal/pacing";
import { FORWARD_TOUCH_GAIN, useForwardInput } from "./live-terminal/useForwardInput";
import { Row } from "./live-terminal/TermRow";
import { forgetReadingRow, rememberReadingRow } from "../lib/liveScrollMemory";
import { LIVE_WINDOW_SCREENS, useLiveEdgeScroll } from "./live-terminal/useLiveEdgeScroll";
import { useTerminalInput } from "./live-terminal/useTerminalInput";
import { useLocalEcho } from "./live-terminal/useLocalEcho";
import { useMouseSelection } from "./live-terminal/useMouseSelection";
import { InputTraceOverlay } from "./live-terminal/InputTraceOverlay";
import { StrokeIcon } from "./icons";
import { reportError } from "../lib/logger";

// Renders a tmux pane from streamed `capture-pane` frames (src/server/live_ws.rs) as DOM text in a natively
// scrolling container.

const MIN_FONT_SIZE = 6;
const MAX_FONT_SIZE = 28;
const LINE_RATIO = 1.2;
const RESIZE_DEBOUNCE_MS = 150;
/** How long the trimmed row count must stay lower before shrinking; outlasts a stalled stream's spinner gaps. */
const SHRINK_DELAY_MS = 1500;
/** Jump report: an upward intent this recent explains a move up. */
const JUMP_INTENT_MS = 500;
/** Jump report: at most one per this interval. */
const JUMP_REPORT_INTERVAL_MS = 10_000;
/** Release velocities (px/ms): below the minimum a drag stops dead; the cap keeps a flick a small continuation. */
const FLICK_MIN_VELOCITY = 0.3;
const FLICK_MAX_VELOCITY = 1.5;
/** A lift this long (ms) after the last move does not coast. */
const FLICK_MAX_PAUSE_MS = 80;
const FLICK_VELOCITY_WINDOW_MS = 100;
/** A forward-mode touch that stays within this travel (px) and time (ms) is a click, not a swipe. */
const TAP_SLOP_PX = 8;
const TAP_MAX_MS = 350;

// `?livedebug=1` shows the geometry and wire stats the view is working from.
const LIVE_DEBUG = typeof location !== "undefined" && new URLSearchParams(location.search).has("livedebug");

export interface MobileLiveTerminalProps {
  frame: LiveFrame | null;
  /** Wire counters for the `?livedebug=1` overlay. */
  liveStats?: LiveStats;
  transport?: "grid" | "snapshot" | null;
  /** Arms the parent's gesture-bound clipboard write before an agent selection release crosses the socket. */
  armAgentClipboard?: () => void;
  connected: boolean;
  active: boolean;
  /** Off the live edge: the capture window is widened and the jump-to-latest button shows. */
  reading: boolean;
  sendResize: (cols: number, rows: number, keep?: string) => void;
  setWindow: (lines: number) => void;
  setCadence: (fast: boolean) => void;
  enterReading: (rows: number) => void;
  returnToLive: (rows: number) => void;
  /** Returns whether the pane will receive the data. */
  sendData: (data: string) => boolean;
  /** The number of the key message sent last on the connection, which frames count back (`ack`). */
  inputSeq?: () => number;
  sendPaste: (text: string, submit: boolean) => boolean;
  /** Uploads a pasted image and resolves to a path the pane can read, or null. */
  uploadPastedImage: (file: File) => Promise<string | null>;
  forwardWheel: (up: boolean, sgr: boolean, col: number, row: number) => void;
  forwardButton: (
    baseButton: number,
    release: boolean,
    motion: boolean,
    sgr: boolean,
    col: number,
    row: number,
  ) => void;
  /** Virtual Ctrl modifier from the mobile toolbar. */
  ctrlActiveRef: RefObject<boolean>;
  clearCtrl: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** On touch devices input focus means the soft keyboard is up. */
  onInputFocusChange: (focused: boolean) => void;
  /** Bottom-align a short screen chat-style (agents); paired shells top-align like a normal terminal. */
  bottomAlign: boolean;
  /** The soft keyboard occludes the viewport; defers the row latch so keyboard-shrunk rows never reach tmux. */
  keyboardOpen: boolean;
  /** Identifies this pane in the per-session reading-position memory (lib/liveScrollMemory), where scrolling
   *  records the reader's place. Omitted: no memory. */
  scrollMemoryKey?: string;
  /** Ask the server to keep the pane's grid (the desktop agent terminal): a narrower or shorter room draws the
   *  same grid, in smaller text when narrower, instead of resizing tmux. */
  keepPaneColumns?: boolean;
  /** The remembered row to reopen on (recalled by the parent at mount); null opens at the live tail. */
  initialReadingRow?: number | null;
  /** Draw plain typing at the cursor before the server echoes it; only while this browser's keys reach the pane. */
  predictEcho?: boolean;
  /** Set on an agent's pane, whose input box always echoes: the columns the box keeps free at the right edge when
   *  its word wrap is known (Claude 2, Codex 1), else null. */
  echoWrapMargin?: number | null;
}

/** Heights behind the iOS standalone bottom band: the app root should reach `screen` in portrait. */
function viewportDebugLine(): string {
  const html = document.documentElement;
  const root = document.getElementById("root")?.getBoundingClientRect().bottom ?? 0;
  const inset = getComputedStyle(html).getPropertyValue("--safe-area-bottom").trim();
  const flags = ["data-ios-standalone", "data-editing"].filter((a) => html.hasAttribute(a)).join(",");
  return `vp inner=${innerHeight} vv=${Math.round(visualViewport?.height ?? 0)} root=${Math.round(root)} screen=${screen.height} sab=${inset} ${flags}`;
}

/** A frame's rows; `lines` is authoritative when present, and `content` ends with a newline that is not a row. */
function frameLines(frame: LiveFrame): string[] {
  if (frame.lines) return frame.lines;
  const content = frame.content.endsWith("\n") ? frame.content.slice(0, -1) : frame.content;
  return content.split("\n");
}

type FlickSample = { x: number; y: number; t: number };

function pushFlickSample(samples: FlickSample[], sample: FlickSample) {
  samples.push(sample);
  while (samples.length > 1 && sample.t - samples[0]!.t > FLICK_VELOCITY_WINDOW_MS) samples.shift();
}

export function MobileLiveTerminal({
  frame: streamFrame,
  liveStats,
  transport,
  armAgentClipboard,
  connected,
  active,
  reading,
  sendResize,
  setWindow,
  setCadence,
  enterReading,
  returnToLive,
  sendData: sendDataRaw,
  inputSeq,
  sendPaste,
  uploadPastedImage,
  forwardWheel,
  forwardButton,
  ctrlActiveRef,
  clearCtrl,
  inputRef,
  onInputFocusChange,
  bottomAlign,
  keyboardOpen,
  predictEcho = false,
  echoWrapMargin,
  scrollMemoryKey,
  keepPaneColumns,
  initialReadingRow = null,
}: MobileLiveTerminalProps) {
  const { settings, update } = useWebSettings();
  const coarse = useIsCoarsePointer();
  const fontKey = coarse ? "mobileFontSize" : "desktopFontSize";
  const configuredFontSize = settings[fontKey];
  // Quotes are stripped so a stray `"` cannot produce an ignored font-family.
  const termFontFamily = (settings.terminalFontFamily ?? "").trim().replace(/"/g, "");
  const fontFamily = termFontFamily ? `"${termFontFamily}", var(--font-mono)` : undefined;
  const [focused, setFocused] = useState(false);
  const [fontSize, setFontSize] = useState(() => configuredFontSize);
  // Adopt a changed setting during render; a pinch drives fontSize live without touching the setting.
  const [lastConfiguredFontSize, setLastConfiguredFontSize] = useState(configuredFontSize);
  if (configuredFontSize !== lastConfiguredFontSize) {
    setLastConfiguredFontSize(configuredFontSize);
    setFontSize(configuredFontSize);
  }
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // A selection holds the painted frame.
  const absorbExposedHistory = useCallback(
    (held: LiveFrame | null, next: LiveFrame | null) => {
      if (!reading || !held || !next) return null;
      const heldLines = frameLines(held);
      const nextLines = frameLines(next);
      const older = held.history - heldLines.length - (next.history - nextLines.length);
      // A frame too short for the whole prefix (scrollback cleared mid-selection) would refold forever.
      if (older <= 0 || older > nextLines.length) return null;
      return { ...held, lines: nextLines.slice(0, older).concat(heldLines) };
    },
    [reading],
  );
  const { value: frame, held: selectionHeld } = useSelectionHold(streamFrame, scrollerRef, absorbExposedHistory);

  // A session keeps the grid it has (see terminalPaneFit): this terminal asks for the grid that fits its room and
  // draws whatever columns the pane has, in smaller text when the pane is wider than the room.
  const keepColumns = !coarse && !!keepPaneColumns;
  const paneCols = keepColumns ? (frame?.cols ?? 0) : 0;
  const [roomWidth, setRoomWidth] = useState(0);
  // The glyph advance at the unscaled font size: the columns asked for, and the text scale, derive from it.
  const baseMeasureRef = useRef<HTMLSpanElement>(null);
  const [baseCharW, setBaseCharW] = useState(() => fontSize * 0.6);
  const idealFit = keepColumns ? paneFit(roomWidth, baseCharW, paneCols) : 1;
  const [fit, setFit] = useState(1);
  const renderFontSize = fontSize * fit;
  const lineH = renderFontSize * LINE_RATIO;
  // Glyph advance measured in the scroller after fonts load, so cols sent to tmux match the real font.
  const measureRef = useRef<HTMLSpanElement>(null);
  const [charW, setCharW] = useState(() => fontSize * 0.6);
  const remeasure = useCallback(() => {
    const w = (measureRef.current?.getBoundingClientRect().width ?? 0) / 20;
    if (w > 0) setCharW((prev) => (Math.abs(prev - w) > 0.01 ? w : prev));
    const base = (baseMeasureRef.current?.getBoundingClientRect().width ?? 0) / 20;
    if (base > 0) setBaseCharW((prev) => (Math.abs(prev - base) > 0.01 ? base : prev));
  }, []);
  useLayoutEffect(() => {
    remeasure();
  }, [remeasure, renderFontSize, fontSize, fontFamily]);
  useEffect(() => {
    const fonts = (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
    // No FontFaceSet in jsdom; the layout-effect measure stands.
    fonts?.ready?.then(() => remeasure()).catch(() => {});
  }, [remeasure]);

  // Glyph advances do not always scale with the font size (hinting snaps them to whole pixels), so the scale that
  // should fit is checked against the glyph as drawn and lowered until the pane's columns really fit the room.
  const idealFitRef = useRef(1);
  useLayoutEffect(() => {
    if (idealFitRef.current !== idealFit) {
      idealFitRef.current = idealFit;
      setFit(idealFit);
      return;
    }
    if (idealFit >= 1 || fit <= MIN_DRAWN_FIT) return;
    const cell = (measureRef.current?.getBoundingClientRect().width ?? 0) / 20;
    const needed = paneCols * cell;
    if (cell > 0 && needed > roomWidth + 0.5) {
      setFit(Math.max(MIN_DRAWN_FIT, Math.floor(fit * (roomWidth / needed) * 1000) / 1000));
    }
  }, [idealFit, fit, paneCols, roomWidth]);

  const rowsRef = useRef(0);
  const readingRef = useRef(reading);
  useEffect(() => {
    readingRef.current = reading;
  }, [reading]);
  // Unchanged lines keep their parse and wrap identity across frames, so memoized rows skip them.
  const [parseCache] = useState(() => new LineParseCache());
  const parsedLines = useMemo(() => (frame ? parseCache.lines(frame.lines ?? frame.content) : []), [frame, parseCache]);
  // Columns rendered at; wrapping keeps a frame readable when another client widened the window.
  const [gridCols, setRenderCols] = useState(0);
  // Lines wrap at the pane's own columns when they are known, never at the narrower room's.
  const renderCols = paneCols > 0 ? paneCols : gridCols;
  const echo = useLocalEcho({
    enabled: predictEcho,
    reading,
    frame,
    lines: parsedLines,
    renderCols,
    agentBox: echoWrapMargin !== undefined,
    wrapMargin: echoWrapMargin ?? null,
  });
  const lines = echo.lines;
  const [wrapCache] = useState(
    () => new WeakMap<AnsiSegment[], { cols: number; rows: AnsiSegment[][]; key: string }>(),
  );
  const visual = useMemo(() => {
    const cols = renderCols > 0 ? renderCols : Number.POSITIVE_INFINITY;
    const rows: AnsiSegment[][] = [];
    const lineStartRow: number[] = new Array(lines.length);
    const keys: string[] = new Array(lines.length);
    const source: Array<{ line: number; wrap: number }> = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      let wrapped = wrapCache.get(line);
      if (!wrapped || wrapped.cols !== cols) {
        // Plain text, so the anchor matches a line whichever producer encoded its style.
        wrapped = {
          cols,
          rows: wrapLine(line, cols),
          key: lineText(line).trimEnd(),
        };
        wrapCache.set(line, wrapped);
      }
      lineStartRow[i] = rows.length;
      keys[i] = wrapped.key;
      wrapped.rows.forEach((row, wrap) => {
        rows.push(row);
        source.push({ line: i, wrap });
      });
    }
    const screenStart = Math.max(0, lines.length - (frame?.rows ?? 0));
    return { keys, rows, lineStartRow, source, screenStart };
  }, [lines, frame?.rows, renderCols, wrapCache]);
  // Links over whole rows, joined across full-width wraps; the caches keep unchanged rows' spans identical.
  const [linkCaches] = useState(() => ({
    match: new WeakMap<AnsiSegment[], { index: number; raw: string }[]>(),
    span: new WeakMap<AnsiSegment[], LinkSpan[]>(),
    text: new WeakMap<AnsiSegment[], string>(),
  }));
  const rowLinks = useMemo(
    () =>
      computeRowLinks(
        visual.rows,
        renderCols > 0 ? renderCols : Number.POSITIVE_INFINITY,
        linkCaches.match,
        linkCaches.span,
        linkCaches.text,
      ),
    [visual, renderCols, linkCaches],
  );
  const screenRows = frame?.rows ?? 0;
  const spacerLines = Math.max(0, (frame?.history ?? 0) - Math.max(0, lines.length - screenRows));
  // A full-screen mouse app's scrollback is not capturable: no spacer, no native scroll, wheels go to the app.
  const altScreen = frame?.altScreen ?? false;
  const forwardMode = altScreen && (frame?.mouse ?? false);
  const effectiveSpacerLines = forwardMode ? 0 : spacerLines;
  // Gestures yield to a selection so WebKit can drag its handles; the layout keeps `forwardMode` so row keys hold.
  const { forwardModeRef, mouseSgrRef } = useTerminalGestureBoundary({
    scrollerRef,
    forwardMode: forwardMode && !selectionHeld,
    mouseSgr: frame?.mouseSgr ?? false,
  });
  const forwardGestures = forwardMode && !selectionHeld;
  const touchForwardYRef = useRef<number | null>(null);
  // WebKit may synthesize a click after a custom forward-mode drag; a moved touch must not raise the keyboard.
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const suppressTouchClickRef = useRef(false);
  useEffect(() => {
    rowsRef.current = screenRows || rowsRef.current;
  }, [screenRows]);

  const lastNonBlankRow = useMemo(() => {
    for (let i = visual.rows.length - 1; i >= 0; i--) {
      if (visual.rows[i]!.some((s) => s.text.trim() !== "")) return i;
    }
    return -1;
  }, [visual]);

  // Rows to render at the live edge: grows at once, shrinks only after SHRINK_DELAY_MS, so trimming trailing
  // blanks for bottom alignment does not bounce with a spinner on the last row.
  const [renderRowCount, setRenderRowCount] = useState(0);
  const shrinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const target = Math.max(0, lastNonBlankRow + 1);
    setRenderRowCount((current) => {
      if (target >= current) {
        if (shrinkTimerRef.current) clearTimeout(shrinkTimerRef.current);
        shrinkTimerRef.current = null;
        return target;
      }
      shrinkTimerRef.current ??= setTimeout(() => {
        shrinkTimerRef.current = null;
        setRenderRowCount(Math.max(0, lastNonBlankRow + 1));
      }, SHRINK_DELAY_MS);
      return current;
    });
  }, [lastNonBlankRow]);
  useEffect(
    () => () => {
      if (shrinkTimerRef.current) clearTimeout(shrinkTimerRef.current);
    },
    [],
  );

  // Scroller position driving row virtualization.
  const [view, setView] = useState({ top: 0, height: 0 });
  const syncView = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (el.scrollLeft !== 0) el.scrollLeft = 0;
    setView((prev) =>
      prev.top === el.scrollTop && prev.height === el.clientHeight
        ? prev
        : { top: el.scrollTop, height: el.clientHeight },
    );
  }, []);

  // The cursor's visual row and column at the live edge, and its pixel top for the keyboard anchor.
  const live = useMemo(() => {
    const none = { row: -1, col: -1, top: null as number | null };
    const frameCursor = !reading ? (frame?.cursor ?? null) : null;
    if (!frameCursor) return none;
    const cursor =
      echo.cursorX != null ? { ...frameCursor, x: echo.cursorX, y: frameCursor.y + echo.cursorDy } : frameCursor;
    const lineIdx = cursorLineIndex(lines.length, screenRows, cursor.y);
    const baseRow = lineIdx < 0 || lineIdx >= lines.length ? -1 : (visual.lineStartRow[lineIdx] ?? -1);
    if (baseRow < 0) return none;
    const cols = renderCols > 0 ? renderCols : Number.POSITIVE_INFINITY;
    const row = baseRow + (Number.isFinite(cols) ? Math.floor(cursor.x / cols) : 0);
    // An agent may park the hardware cursor in blank rows below its UI; its own caret stays visible instead.
    if (row > lastNonBlankRow) return none;
    const col = Number.isFinite(cols) ? cursor.x % cols : cursor.x;
    return { row, col, top: (effectiveSpacerLines + row) * lineH };
  }, [
    reading,
    frame,
    echo.cursorX,
    echo.cursorDy,
    lines.length,
    screenRows,
    visual,
    renderCols,
    effectiveSpacerLines,
    lineH,
    lastNonBlankRow,
  ]);

  // One view sync per painted frame; scroll events fire per pixel.
  const viewSyncRafRef = useRef(0);
  const scheduleViewSync = useCallback(() => {
    // A scrollbar jump can cross the entire overscan. Mount its rows before the browser paints the spacer.
    const el = scrollerRef.current;
    if (el && view.height > 0 && Math.abs(el.scrollTop - view.top) >= view.height) {
      flushSync(syncView);
      return;
    }
    if (viewSyncRafRef.current !== 0) return;
    viewSyncRafRef.current = requestAnimationFrame(() => {
      viewSyncRafRef.current = 0;
      syncView();
    });
  }, [syncView, view]);
  useEffect(() => () => cancelAnimationFrame(viewSyncRafRef.current), []);

  const {
    touchActiveRef,
    latchRef,
    cursorFromEndRef,
    liveDetachedRef,
    forceLiveRef,
    liveScrollTarget,
    pinIfWasAtBottom,
    atBottom,
    onScroll,
    jumpToLatest,
  } = useLiveEdgeScroll({
    scrollerRef,
    lineH,
    rowsRef,
    reading,
    enterReading,
    returnToLive,
    forwardModeRef,
    scheduleViewSync,
    // Toolbar wrapping can shorten the view without covering the prompt.
    softKeyboard: coarse && keyboardOpen,
  });

  // A tap raises the keyboard; focus() must stay synchronous for iOS. A click ending a selection is left alone.
  const focusInputOnTap = useCallback(() => {
    if (suppressTouchClickRef.current) {
      suppressTouchClickRef.current = false;
      return;
    }
    if (document.activeElement === inputRef.current) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    inputRef.current?.focus();
  }, [inputRef]);

  // A viewport point as a 1-based pane-0 cell, measured from the (possibly bottom-aligned) rendered content.
  const pointerCell = useCallback(
    (clientX: number, clientY: number) => {
      const el = scrollerRef.current;
      if (!el || charW <= 0 || lineH <= 0) return { col: 1, row: 1 };
      const r = el.getBoundingClientRect();
      const gridTop = el.querySelector<HTMLElement>("[data-live-content]")?.getBoundingClientRect().top ?? r.top;
      // An unsplit frame sends no width, and the pane may be wider than the wrapped render, so columns go unclamped.
      const pane0 = frame?.pane0 ?? {
        cols: Number.POSITIVE_INFINITY,
        rows: Math.max(1, screenRows || rowsRef.current),
      };
      const visualCol = Math.floor((clientX - r.left) / charW) + 1;
      const visualRow = Math.floor((clientY - gridTop) / lineH) - effectiveSpacerLines;
      const rowWidth = (i: number) => visual.rows[i]!.reduce((n, s) => n + textWidth(s.text), 0);
      const screenTopLine = Math.max(0, lines.length - screenRows);
      const { compositeRow, compositeCol } = unwrapPointer(
        visualRow,
        visualCol,
        visual.source,
        rowWidth,
        screenTopLine,
      );
      return pointerPaneCell(compositeCol, compositeRow, pane0);
    },
    [charW, lineH, screenRows, effectiveSpacerLines, lines.length, visual, frame?.pane0],
  );
  // Touch wheels report at pane 0's middle row: position-aware apps ignore wheels over their input box.
  const inputPaneMiddleRow = useCallback(
    () => Math.max(1, Math.round((frame?.pane0?.rows ?? rowsRef.current) / 2)),
    [frame?.pane0?.rows],
  );

  const forward = useForwardInput({
    streamFrame,
    lineH,
    rowsRef,
    forwardModeRef,
    mouseSgrRef,
    pointerCell,
    inputPaneMiddleRow,
    forwardWheel,
    forwardButton,
    inputRef,
    armAgentClipboard,
  });
  const { wheelAccumRef, enqueueTouchWheelDelta, cancelTouchWheelQueue, startMomentum, stopMomentum } = forward;
  // Recent drag samples for the release velocity.
  const flickSamplesRef = useRef<FlickSample[]>([]);
  // Every input path funnels through here, so typing interrupts a coast instead of queueing behind it,
  // and a reader in scrollback is brought to the live prompt the keystroke lands at.
  const echoSent = echo.sent;
  const sendData = useCallback(
    (data: string) => {
      stopMomentum();
      cancelTouchWheelQueue();
      if (!forwardModeRef.current && (readingRef.current || liveDetachedRef.current)) jumpToLatest();
      // The key goes out first: a prediction never stands between a key and the session.
      const delivered = sendDataRaw(data);
      echoSent(data, delivered, delivered && inputSeq ? inputSeq() : null);
      return delivered;
    },
    [
      inputSeq,
      sendDataRaw,
      stopMomentum,
      cancelTouchWheelQueue,
      echoSent,
      forwardModeRef,
      liveDetachedRef,
      jumpToLatest,
    ],
  );

  const pinchRef = useRef<{
    startDist: number;
    startSize: number;
    changed: boolean;
  } | null>(null);
  // Bumped when a font-changing pinch ends, so the resize commits once at gesture end.
  const [pinchGeneration, setPinchGeneration] = useState(0);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchScrollStartYRef = useRef<number | null>(null);
  const resetTouch = () => {
    touchForwardYRef.current = null;
    touchScrollStartYRef.current = null;
    touchStartRef.current = null;
  };
  const endPinch = () => {
    const changed = pinchRef.current?.changed;
    pinchRef.current = null;
    if (!changed) return;
    setPinchGeneration((g) => g + 1);
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => update({ [fontKey]: fontSize }), 400);
  };
  // Records forward-mode finger travel as queued wheel notches; returns false for a zero move.
  const trackForwardDrag = (touch: { clientX: number; clientY: number }) => {
    const dy = touch.clientY - touchForwardYRef.current!;
    const start = touchStartRef.current;
    if (start && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > TAP_SLOP_PX) {
      suppressTouchClickRef.current = true;
    }
    touchForwardYRef.current = touch.clientY;
    pushFlickSample(flickSamplesRef.current, {
      x: touch.clientX,
      y: touch.clientY,
      t: performance.now(),
    });
    // Finger down reveals older content, a wheel up, hence the negation.
    enqueueTouchWheelDelta(-dy * FORWARD_TOUCH_GAIN, touch.clientX, touch.clientY);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    touchActiveRef.current = true;
    stopMomentum();
    cancelTouchWheelQueue();
    flickSamplesRef.current = [];
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    if (e.touches.length === 2) {
      pinchRef.current = {
        startDist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        startSize: fontSize,
        changed: false,
      };
      resetTouch();
      return;
    }
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: a.clientX,
      y: a.clientY,
      t: performance.now(),
    };
    suppressTouchClickRef.current = false;
    if (forwardModeRef.current) {
      touchForwardYRef.current = a.clientY;
      wheelAccumRef.current = 0;
      flickSamplesRef.current = [{ x: a.clientX, y: a.clientY, t: performance.now() }];
    } else {
      // Detach now: iOS fires touchcancel when promoting the drag to a native scroll, finger still down.
      liveDetachedRef.current = true;
      touchScrollStartYRef.current = a.clientY;
    }
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const t0 = e.touches[0]!;
    if (e.touches.length === 2 && pinchRef.current) {
      e.preventDefault();
      const dist = Math.hypot(t0.clientX - e.touches[1]!.clientX, t0.clientY - e.touches[1]!.clientY);
      const { startDist, startSize } = pinchRef.current;
      if (startDist > 0) {
        const next = Math.round(Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, startSize * (dist / startDist))));
        if (next !== startSize) pinchRef.current.changed = true;
        setFontSize(next);
      }
    } else if (e.touches.length === 1 && forwardModeRef.current && touchForwardYRef.current != null) {
      // Page pan is blocked by touch-action on the scroller; React's touch listeners are passive.
      trackForwardDrag(t0);
    } else if (e.touches.length === 1 && !forwardModeRef.current && touchScrollStartYRef.current != null) {
      // A real scroll (past 8px) enters reading mode at once, so live appends stop sliding rows under the finger.
      if (Math.abs(t0.clientY - touchScrollStartYRef.current) > 8) {
        suppressTouchClickRef.current = true;
        enterReading(rowsRef.current);
      }
    }
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      const finalTouch = e.changedTouches[0];
      const start = touchStartRef.current;
      // A link keeps its native tap.
      const tap =
        finalTouch &&
        start &&
        forwardModeRef.current &&
        touchForwardYRef.current != null &&
        !suppressTouchClickRef.current &&
        Math.hypot(finalTouch.clientX - start.x, finalTouch.clientY - start.y) <= TAP_SLOP_PX &&
        performance.now() - start.t < TAP_MAX_MS &&
        !(e.target as Element | null)?.closest?.("a[href]")
          ? finalTouch
          : null;
      if (tap) {
        // Cancelling touchend stops the compatibility mouse events and click that would raise the keyboard.
        e.preventDefault();
        suppressTouchClickRef.current = true;
        forward.forwardTap(tap.clientX, tap.clientY);
      } else if (forwardModeRef.current && touchForwardYRef.current != null) {
        // A quick iOS swipe can coalesce every move into touchend.
        if (finalTouch && finalTouch.clientY !== touchForwardYRef.current) trackForwardDrag(finalTouch);
        const samples = flickSamplesRef.current;
        const first = samples[0];
        const last = samples[samples.length - 1];
        if (first && last && last.t > first.t && performance.now() - last.t <= FLICK_MAX_PAUSE_MS) {
          const raw = (last.y - first.y) / (last.t - first.t);
          const v = Math.max(-FLICK_MAX_VELOCITY, Math.min(FLICK_MAX_VELOCITY, raw));
          if (Math.abs(v) >= FLICK_MIN_VELOCITY) startMomentum(v, last.x, last.y);
        }
      }
      flickSamplesRef.current = [];
      touchActiveRef.current = false;
      resetTouch();
      // Ending at the bottom (a tap, or a scroll back down) re-attaches, undoing touchstart's detach.
      if (atBottom()) {
        liveDetachedRef.current = false;
        returnToLive(rowsRef.current * LIVE_WINDOW_SCREENS);
      }
    }
    if (e.touches.length < 2 && pinchRef.current) endPinch();
  };
  // touchcancel fires with the finger often still down (iOS native scroll promotion): stop tracking, never settle.
  const onTouchCancel = () => {
    touchActiveRef.current = false;
    resetTouch();
    flickSamplesRef.current = [];
    endPinch();
  };
  useEffect(
    () => () => {
      if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    },
    [],
  );

  // Grid sizing from the latched maximum height; the latch resets when the width changes.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const compute = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (width <= 0 || height <= 0) return;
      let cols = Math.floor(width / charW);
      let rowLineH = lineH;
      const keeping = keepColumns && baseCharW > 0;
      if (keeping) {
        // Ask at the full font size; the server answers with the columns the pane keeps.
        cols = Math.floor(width / baseCharW);
        // Rows come from the full font size too: smaller text shows more history above an unchanged screen.
        rowLineH = fontSize * LINE_RATIO;
      }
      const latch = latchRef.current;
      const widthChanged = Math.abs(width - latch.width) > 1;
      // Mid-pinch, or with the keyboard up before a latch exists, only the render width may change.
      if (pinchRef.current || (keyboardOpen && (widthChanged || latch.maxHeight === 0))) {
        if (cols >= 20) setRenderCols(cols);
        return;
      }
      if (widthChanged) {
        latch.width = width;
        latch.maxHeight = height;
      } else if (height > latch.maxHeight && !keyboardOpen) {
        // With the keyboard up the bottom bar is hidden, and that room must not resize the agent's pane.
        latch.maxHeight = height;
      }
      const rows = Math.floor(latch.maxHeight / rowLineH);
      // Implausibly small means a hidden or transitioning container.
      if (cols < 20 || rows < 5) return;
      if (keeping) setRoomWidth(width);
      rowsRef.current = rows;
      setRenderCols(cols);
      if (keeping) sendResize(cols, rows, columnsScale(fontSize));
      else sendResize(cols, rows);
      if (!readingRef.current) setWindow(rows * LIVE_WINDOW_SCREENS);
    };
    const ro = new ResizeObserver(() => {
      pinIfWasAtBottom();
      if (timer) clearTimeout(timer);
      timer = setTimeout(compute, RESIZE_DEBOUNCE_MS);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [
    active,
    charW,
    lineH,
    latchRef,
    sendResize,
    setWindow,
    pinIfWasAtBottom,
    keyboardOpen,
    pinchGeneration,
    keepColumns,
    baseCharW,
    fontSize,
  ]);

  // Opening the keyboard means typing: return to the live prompt before the viewport shrinks. Focus counts only
  // on touch, where it is the keyboard opening; a desktop click focuses just so the physical keyboard types.
  const focusOpensKeyboard = focused && coarse;
  useEffect(() => {
    if (!keyboardOpen && !focusOpensKeyboard) return;
    const id = requestAnimationFrame(() => {
      const el = scrollerRef.current;
      if (!el) return;
      forceLiveRef.current = true;
      liveDetachedRef.current = false;
      returnToLive(rowsRef.current * LIVE_WINDOW_SCREENS);
      el.scrollTop = liveScrollTarget(el);
      syncView();
    });
    return () => cancelAnimationFrame(id);
  }, [focusOpensKeyboard, keyboardOpen, forceLiveRef, liveDetachedRef, liveScrollTarget, returnToLive, syncView]);

  // Fast cadence only for the visible, active pane at the live edge.
  useEffect(() => {
    const sync = () => setCadence(active && document.visibilityState === "visible" && !reading);
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [active, reading, setCadence]);

  const [frameTiming] = useState(() => new FrameTimingProbe());
  useLayoutEffect(() => {
    if (LIVE_DEBUG && streamFrame) frameTiming.record(performance.now(), streamFrame.receivedAt);
  }, [streamFrame, frameTiming]);

  // Loaded lines wrap to more rows than the spacer rows they replace, and trimming the oldest scrollback removes
  // rows, so either would move a detached reader's text; restore the line they were reading.
  const anchorLayoutRef = useRef<{
    key: string | undefined;
    spacer: number;
    layout: RowLayout;
    lineH: number;
    top: number;
    cols: number;
  } | null>(null);
  // The browser clamps the scroller when the saved page disappears. Keep just its
  // text context and fractional offset until the same pane supplies those lines again.
  const missingRef = useRef<ScrollAnchor | null>(null);
  // Jump report (docs/guides/web/terminal.md, `live-terminal.jump`): a move up of more than a row with no upward
  // wheel, press, or touch on the scroller in the last JUMP_INTENT_MS is logged with the scroll geometry.
  const upIntentAtRef = useRef(Number.NEGATIVE_INFINITY);
  const lastJumpReportRef = useRef(Number.NEGATIVE_INFINITY);
  const lastScrollGeomRef = useRef({ top: 0, height: 0 });
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const mark = () => {
      missingRef.current = null;
      upIntentAtRef.current = performance.now();
    };
    const onWheelIntent = (e: WheelEvent) => {
      if (e.deltaY < 0) mark();
      else if (e.deltaY > 0 && missingRef.current) {
        missingRef.current = null;
        if (atBottom()) jumpToLatest();
      }
    };
    el.addEventListener("wheel", onWheelIntent, {
      capture: true,
      passive: true,
    });
    el.addEventListener("pointerdown", mark, { capture: true, passive: true });
    el.addEventListener("touchstart", mark, { capture: true, passive: true });
    return () => {
      el.removeEventListener("wheel", onWheelIntent, { capture: true });
      el.removeEventListener("pointerdown", mark, { capture: true });
      el.removeEventListener("touchstart", mark, { capture: true });
    };
  }, [atBottom, jumpToLatest]);
  const jumpStateRef = useRef({
    spacer: 0,
    lines: 0,
    renderRows: 0,
    frameRows: 0,
    history: 0,
    cols: 0,
  });
  useEffect(() => {
    jumpStateRef.current = {
      spacer: effectiveSpacerLines,
      lines: lines.length,
      renderRows: renderRowCount,
      frameRows: screenRows,
      history: frame?.history ?? 0,
      cols: renderCols,
    };
  }, [effectiveSpacerLines, lines.length, renderRowCount, screenRows, frame, renderCols]);
  const reportJumpIfUnasked = useCallback(
    (el: HTMLDivElement) => {
      const prev = lastScrollGeomRef.current;
      lastScrollGeomRef.current = {
        top: el.scrollTop,
        height: el.scrollHeight,
      };
      if (el.scrollTop >= prev.top - lineH) return;
      const now = performance.now();
      if (touchActiveRef.current || selectionHeld || now - upIntentAtRef.current < JUMP_INTENT_MS) return;
      if (now - lastJumpReportRef.current < JUMP_REPORT_INTERVAL_MS) return;
      lastJumpReportRef.current = now;
      const st = jumpStateRef.current;
      const r = Math.round;
      reportError(
        `live terminal view moved up without an upward scroll: scrollTop ${r(prev.top)} -> ${r(el.scrollTop)}, ` +
          `scrollHeight ${prev.height} -> ${el.scrollHeight}, clientHeight ${el.clientHeight}, ` +
          `target ${r(liveScrollTarget(el))}, reading ${readingRef.current}, detached ${liveDetachedRef.current}, ` +
          `coarse ${coarse}, latchHeight ${latchRef.current.maxHeight}, cursorFromEnd ${cursorFromEndRef.current ?? "none"}, ` +
          `lineH ${lineH}, spacer ${st.spacer}, lines ${st.lines}, renderRows ${st.renderRows}, ` +
          `frameRows ${st.frameRows}, history ${st.history}, cols ${st.cols}`,
        { level: "warn", target: "live-terminal.jump" },
      );
    },
    [coarse, lineH, liveScrollTarget, selectionHeld, touchActiveRef, liveDetachedRef, latchRef, cursorFromEndRef],
  );
  // `initialReadingRow` is applied once, on the first frame that reaches it (or the first streamed one); until
  // then the pane sits "at the bottom" of too little content, and no scroll event may save, forget, or leave
  // reading mode.
  const restorePendingRef = useRef(initialReadingRow != null);
  const onScrollerScroll = useCallback(() => {
    if (restorePendingRef.current) return;
    if (missingRef.current) {
      // Only ignore the scroll caused by this layout. A scrollbar drag wins.
      if (anchorLayoutRef.current?.top === scrollerRef.current?.scrollTop) return;
      missingRef.current = null;
    }
    if (anchorLayoutRef.current && scrollerRef.current) anchorLayoutRef.current.top = scrollerRef.current.scrollTop;
    if (scrollerRef.current && !forwardModeRef.current) reportJumpIfUnasked(scrollerRef.current);
    onScroll();
    const el = scrollerRef.current;
    if (el && scrollMemoryKey && !forwardModeRef.current) {
      if (atBottom()) forgetReadingRow(scrollMemoryKey);
      else rememberReadingRow(scrollMemoryKey, el.scrollTop / lineH);
    }
  }, [onScroll, reportJumpIfUnasked, forwardModeRef, atBottom, scrollMemoryKey, lineH]);
  useLayoutEffect(() => {
    if (live.top != null && scrollerRef.current) {
      cursorFromEndRef.current = scrollerRef.current.scrollHeight - live.top;
    }
    // Reopening a session the reader left mid-history: put them back on those lines before the first pin can
    // take them to the live tail.
    const restoreEl = scrollerRef.current;
    if (restorePendingRef.current && restoreEl && visual.rows.length > 0 && initialReadingRow != null) {
      const target = initialReadingRow * lineH;
      const maxTop = Math.max(0, restoreEl.scrollHeight - restoreEl.clientHeight);
      if (forwardMode) restorePendingRef.current = false;
      else if (maxTop >= target || connected) {
        restorePendingRef.current = false;
        restoreEl.scrollTop = Math.min(target, maxTop);
        if (!atBottom()) {
          liveDetachedRef.current = true;
          enterReading(rowsRef.current || screenRows);
        } else returnToLive(rowsRef.current * LIVE_WINDOW_SCREENS);
      }
    }
    const el = scrollerRef.current;
    const previous = anchorLayoutRef.current;
    const prev = previous?.key === scrollMemoryKey ? previous : null;
    const cleared = altScreen || (frame?.history === 0 && !!prev?.layout.screenStart);
    if (!reading || cleared || !prev || !active) missingRef.current = null;
    if (el && readingRef.current && (cleared || !reading)) {
      liveDetachedRef.current = false;
      if (scrollMemoryKey) forgetReadingRow(scrollMemoryKey);
      if (reading) returnToLive(rowsRef.current * LIVE_WINDOW_SCREENS);
      el.scrollTop = liveScrollTarget(el);
    }
    pinIfWasAtBottom();
    if (el && prev && liveDetachedRef.current && !forwardMode && (keepColumns || prev.lineH === lineH)) {
      // Shrunken content has already clamped scrollTop to the bottom; the last known position predates that.
      const clamped = el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
      const from = clamped ? Math.max(el.scrollTop, prev.top) : el.scrollTop;
      if (!missingRef.current) {
        const anchor = scrollAnchor(from, el.clientHeight, prev.spacer, prev.layout, prev.lineH);
        const top = anchor && anchoredScrollTop(anchor, effectiveSpacerLines, visual, lineH, prev.cols === renderCols);
        if (top != null && Math.abs(top - el.scrollTop) >= 1) el.scrollTop = top;
        if (
          active &&
          reading &&
          initialReadingRow != null &&
          !cleared &&
          clamped &&
          prev.top > el.scrollTop + 1 &&
          anchor?.probe === 0 &&
          anchor.context.length &&
          (top == null || top > el.scrollTop + 1)
        ) {
          missingRef.current = anchor;
        }
      }
      if (missingRef.current && !effectiveSpacerLines && visual !== prev.layout) {
        const restored = recoveredScrollTop(missingRef.current, visual, lineH);
        if (restored != null && restored <= el.scrollHeight - el.clientHeight) {
          el.scrollTop = restored;
          missingRef.current = null;
        }
      }
    }
    anchorLayoutRef.current = {
      key: scrollMemoryKey,
      spacer: effectiveSpacerLines,
      layout: visual,
      lineH,
      top: el?.scrollTop ?? 0,
      cols: renderCols,
    };
    // Match the virtualization window to the pinned position before paint.
    syncView();
    // `renderRowCount` changes the content height at the live edge, which must re-pin.
  }, [
    visual,
    effectiveSpacerLines,
    forwardMode,
    lineH,
    live,
    renderRowCount,
    keepColumns,
    renderCols,
    cursorFromEndRef,
    liveDetachedRef,
    pinIfWasAtBottom,
    syncView,
    active,
    reading,
    frame?.history,
    altScreen,
    scrollMemoryKey,
    liveScrollTarget,
    initialReadingRow,
    connected,
    atBottom,
    enterReading,
    returnToLive,
    screenRows,
  ]);

  // Scroll offsets snap to device pixels. With fractional row heights, changing the
  // history length otherwise moves the prompt by the rounding error at the bottom.
  useLayoutEffect(() => {
    const content = contentRef.current;
    const el = scrollerRef.current;
    if (!bottomAlign || !content || !el) return;
    const pinned =
      !reading &&
      !altScreen &&
      el.scrollHeight > el.clientHeight &&
      el.scrollHeight - el.clientHeight - el.scrollTop < 1;
    // Desktop panes can have a fractional height. Touch keeps the same integer
    // height used by the soft keyboard anchor.
    const offset = pinned
      ? el.scrollTop +
        (coarse ? el.clientHeight : el.getBoundingClientRect().height) -
        content.getBoundingClientRect().height
      : 0;
    content.style.top = offset && Math.abs(offset) < 1 ? `${offset}px` : "";
    if (coarse) return;
    // A positive offset can extend scrollHeight. Clear it before the next layout measures the live edge.
    return () => {
      content.style.top = "";
    };
  }, [coarse, bottomAlign, reading, altScreen, view, visual, renderRowCount, effectiveSpacerLines, lineH]);

  const input = useTerminalInput({
    active,
    inputRef,
    ctrlActiveRef,
    clearCtrl,
    sendData,
    sendPaste,
    uploadPastedImage,
    isAgentPane: bottomAlign,
  });
  const mouseSelection = useMouseSelection({ scrollerRef, forwardModeRef, touchActiveRef });

  const cursorRow = connected && !reading ? live.row : -1;
  // Trailing blanks are trimmed only at the normal-screen live edge: reading must keep scrollHeight stable, and
  // a full-screen app owns its whole grid.
  // The debounced count shrinks late but grows in this same render: its state lags a commit, and a frame turning
  // spacer into rows would otherwise render short of its height, so the browser clamps scrollTop and the reader is
  // thrown to unrelated lines.
  const visibleRowCount =
    reading || altScreen
      ? visual.rows.length
      : Math.min(Math.max(renderRowCount, lastNonBlankRow + 1), visual.rows.length);
  const { blocks, bottomPadLines } = mountedBlocks(visibleRowCount, effectiveSpacerLines, view, lineH);

  return (
    <div className="absolute inset-0" data-live-terminal>
      <div
        ref={scrollerRef}
        onScroll={onScrollerScroll}
        onWheel={forward.onWheel}
        onClick={focusInputOnTap}
        // Capture, so a press consumed below (forward drags, selections) still makes this the stray paste's target.
        onPointerDownCapture={(e) => {
          input.markInteracted();
          mouseSelection.onPointerDown(e);
        }}
        onPointerDown={forward.onPointerDown}
        onPointerMove={forward.onPointerMove}
        onPointerUp={forward.endPointerForward}
        onPointerCancel={forward.endPointerForward}
        onContextMenu={(e) => {
          if (forwardModeRef.current) e.preventDefault();
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        // Insets, not padding: padding would inflate clientWidth/clientHeight and over-count the grid sent to tmux.
        // The desktop side inset keeps column 0 clear of the parent's 1px pane frame; touch draws no frame.
        className={`absolute ${coarse ? "inset-x-[2px]" : "inset-x-[6px]"} top-0 bottom-[8px] font-mono flex flex-col ${
          forwardMode ? "overflow-hidden" : "overflow-y-auto overflow-x-clip"
        }`}
        style={
          {
            fontSize: `${renderFontSize}px`,
            fontFamily,
            lineHeight: `${lineH}px`,
            // A variable, so a re-measure restyles mounted rows without re-rendering them.
            "--term-cell": `${charW}px`,
            background: "var(--term-bg, #1c1c1f)",
            color: "var(--term-fg, #e4e4e7)",
            // A fixed grid: ligatures would merge cells.
            fontVariantLigatures: "none",
            fontFeatureSettings: '"liga" 0, "calt" 0',
            overscrollBehavior: "contain",
            // Declarative, because React's touch listeners are passive and cannot stop the page pan.
            touchAction: forwardGestures ? "none" : undefined,
            // No -webkit-overflow-scrolling: Safari rasterizes that layer at 1x. Browser scroll anchoring is off
            // because the layout effect re-anchors the reader by pane line.
            overflowAnchor: "none",
          } as CSSProperties
        }
      >
        <span
          ref={measureRef}
          aria-hidden="true"
          className="absolute whitespace-pre"
          style={{ visibility: "hidden", pointerEvents: "none" }}
        >
          MMMMMMMMMMMMMMMMMMMM
        </span>
        <span
          ref={baseMeasureRef}
          aria-hidden="true"
          className="absolute whitespace-pre"
          style={{ visibility: "hidden", pointerEvents: "none", fontSize: `${fontSize}px` }}
        >
          MMMMMMMMMMMMMMMMMMMM
        </span>
        {/* `mt-auto` bottom-aligns a short screen; it collapses once content overflows. */}
        <div ref={contentRef} className={`relative whitespace-pre ${bottomAlign ? "mt-auto" : ""}`} data-live-content>
          {blocks.flatMap(({ padLines, start, end }, block) => [
            padLines > 0 ? (
              <div key={`pad-${block}`} style={{ height: `${padLines * lineH}px` }} aria-hidden="true" />
            ) : null,
            // Keyed by pane line (invariant as the agent appends) and wrap offset. Pads sit in the same flat
            // list because a wrapper keyed on the range would remount rows and drop the selection.
            ...visual.rows.slice(start, end).map((segs, j) => {
              const i = start + j;
              const src = visual.source[i]!;
              return (
                <Row
                  key={`${effectiveSpacerLines + src.line}:${src.wrap}`}
                  segs={segs}
                  cursorCol={i === cursorRow ? live.col : null}
                  focused={i === cursorRow && focused}
                  links={rowLinks[i]}
                />
              );
            }),
          ])}
          {bottomPadLines > 0 && <div style={{ height: `${bottomPadLines * lineH}px` }} aria-hidden="true" />}
        </div>
      </div>

      {LIVE_DEBUG && (
        <div
          aria-hidden="true"
          className="absolute top-1 left-1 z-20 font-mono text-[10px] leading-tight text-amber-300 bg-black/80 rounded px-1.5 py-1 pointer-events-none whitespace-pre"
          data-live-debug
        >
          {[
            `rows=${frame?.rows ?? "-"} hist=${frame?.history ?? "-"} lines=${lines.length}`,
            `grid=${renderCols}cols spacer=${spacerLines} lastNonBlank=${lastNonBlankRow}`,
            `cur=${frame?.cursor ? `${frame.cursor.x},${frame.cursor.y}` : "null"} -> row=${live.row} col=${live.col}`,
            `lineH=${lineH.toFixed(2)} charW=${charW.toFixed(3)}`,
            `seq=${frame?.seq ?? "-"} alt=${altScreen ? 1 : 0} fps=${frameTiming.fps().toFixed(1)} paint=${frameTiming
              .meanPaintMs()
              .toFixed(1)}ms`,
            `transport=${transport ?? "-"} frames=${liveStats?.frames ?? "-"} patches=${
              liveStats?.patches ?? "-"
            } resyncs=${liveStats?.resyncs ?? "-"} wire=${
              liveStats ? `${(liveStats.wireBytes / 1024).toFixed(1)}k` : "-"
            }`,
            viewportDebugLine(),
          ].join("\n")}
        </div>
      )}
      {LIVE_DEBUG && <InputTraceOverlay inputRef={inputRef} active={active} />}

      {(reading || selectionHeld) && (
        <button
          type="button"
          onClick={jumpToLatest}
          aria-label="Back to live"
          className={`absolute ${coarse ? "right-[60px] bottom-3" : "right-3 bottom-16"} z-10 w-10 h-10 rounded-full bg-surface-800/90 border border-surface-700/30 text-text-secondary flex items-center justify-center shadow-lg backdrop-blur-sm active:scale-95 motion-safe:animate-[fadeIn_200ms_ease-out]`}
        >
          <StrokeIcon size={16} strokeWidth="2" hidden>
            <polyline points="6 9 12 15 18 9" />
          </StrokeIcon>
        </button>
      )}

      <textarea
        ref={inputRef}
        aria-label="Live terminal input"
        className="absolute bottom-2 left-2 w-px h-px opacity-0"
        // iOS draws the caret ignoring opacity; caret-color hides it.
        style={{
          fontSize: "16px",
          caretColor: "transparent",
          color: "transparent",
        }}
        onFocus={() => {
          input.markInteracted();
          setFocused(true);
          onInputFocusChange(true);
        }}
        onBlur={() => {
          setFocused(false);
          onInputFocusChange(false);
        }}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onKeyDownCapture={(e) => input.onKeyDownCapture(e.nativeEvent)}
        onKeyDown={(e) => input.onKeyDown(e.nativeEvent)}
        onPaste={(e) => input.onPaste(e.nativeEvent)}
        onCompositionStart={() => input.onCompositionStart()}
        onCompositionEnd={() => input.onCompositionEnd()}
      />
    </div>
  );
}
