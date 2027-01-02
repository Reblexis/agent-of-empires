import type { LiveFrame } from "../hooks/useLiveTerminal";
import { forgetKept, keep, kept } from "./deviceStore";
import { mergeFrame, type HistoryCache } from "./liveHistory";

// This browser's memory of the screens it showed (and prefetched), so opening a session draws its last known screen
// at once while the live stream connects (docs/guides/web/terminal.md, "Switching sessions"). Module scope: it
// outlives the terminal views. The most recent ones are also kept on the device, for a page opened without a
// connection.

/** How many session screens are remembered, most recently shown first. */
export const REMEMBERED_SCREENS = 32;
/** How many scrollback copies are remembered ("Scrollback is local"); each can hold 4000 lines, so fewer. */
export const REMEMBERED_HISTORIES = 8;
/** Floor between two prefetches of the same session. */
export const PREFETCH_INTERVAL_MS = 10_000;

const screens = new Map<string, LiveFrame>();
const lastPrefetch = new Map<string, number>();
const histories = new Map<string, HistoryCache>();
/** The grid this page's terminal last asked for, per terminal surface. */
const grids = new Map<string, { cols: number; rows: number }>();

/** One entry per session and terminal surface (agent pane, paired shells). */
export const screenKey = (sessionId: string, wsPath: string) => `${sessionId} ${wsPath}`;

export function rememberScreen(key: string, frame: LiveFrame) {
  // Map order is insertion order: re-inserting makes the key most recent.
  screens.delete(key);
  screens.set(key, frame);
  while (screens.size > REMEMBERED_SCREENS) screens.delete(screens.keys().next().value!);
  if (frame.seq !== undefined) keepSoon(key);
}

export function recallScreen(key: string): LiveFrame | undefined {
  return screens.get(key);
}

/** A terminal surface on this page measured itself. */
export function noteGrid(wsPath: string, grid: { cols: number; rows: number }) {
  grids.set(wsPath, grid);
}

/** The remembered screen, when it was drawn at the size this page's terminal has now: one drawn at another size
 *  (a narrower window, another device) would show wrongly wrapped until the stream replaces it. A screen streamed
 *  while another device controlled the size (`grid: null`) is what the stream will show again. */
export function recallFittingScreen(sessionId: string, wsPath: string): LiveFrame | undefined {
  const frame = screens.get(screenKey(sessionId, wsPath));
  if (!frame || frame.grid === null) return frame;
  const want = grids.get(wsPath);
  if (!want) return undefined;
  if (frame.grid) return frame.grid.cols === want.cols && frame.grid.rows === want.rows ? frame : undefined;
  return frame.rows === want.rows ? frame : undefined;
}

export function rememberHistory(key: string, cache: HistoryCache) {
  histories.delete(key);
  histories.set(key, cache);
  while (histories.size > REMEMBERED_HISTORIES) histories.delete(histories.keys().next().value!);
}

export function recallHistory(key: string): HistoryCache | undefined {
  return histories.get(key);
}

/** Fetch a session's current agent screen into memory, as a picture of the pane (no cursor, no history). */
export async function prefetchScreen(sessionId: string, now = Date.now()) {
  if (now - (lastPrefetch.get(sessionId) ?? Number.NEGATIVE_INFINITY) < PREFETCH_INTERVAL_MS) return;
  lastPrefetch.set(sessionId, now);
  let content: string;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/output?format=ansi&lines=1`);
    if (!res.ok) return;
    const body = (await res.json()) as { content?: unknown };
    if (typeof body.content !== "string") return;
    content = body.content;
  } catch {
    return;
  }
  const rows = content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
  rememberScreen(screenKey(sessionId, "live-ws"), {
    content,
    rows,
    history: 0,
    cursor: null,
    altScreen: false,
    mouse: false,
    mouseSgr: false,
  });
}

/** Every frame changes a screen, so the device copy follows at this pace, and at once when the page is left. */
const KEEP_EVERY_MS = 15_000;
const KEPT = "terminals";
interface KeptTerminal {
  key: string;
  screen: LiveFrame;
  history: HistoryCache | undefined;
}
const changed = new Set<string>();
let keepTimer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function keepSoon(key: string) {
  changed.add(key);
  keepTimer ??= setTimeout(() => void keepScreens(), KEEP_EVERY_MS);
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void keepScreens();
  });
}

const entryOf = (key: string) => `${KEPT}:${key}`;

/** Write the changed terminals among the most recent ones. */
export async function keepScreens(): Promise<void> {
  clearTimeout(keepTimer);
  keepTimer = undefined;
  if (!changed.size) return;
  const recent = [...screens.keys()].filter((key) => screens.get(key)!.seq !== undefined).slice(-REMEMBERED_HISTORIES);
  const writes = recent
    .filter((key) => changed.has(key))
    .map((key) => {
      const row: KeptTerminal = { key, screen: screens.get(key)!, history: histories.get(key) };
      const size = (row.history?.lines ?? []).reduce((sum, l) => sum + l.length, row.screen.content.length * 2);
      return keep(entryOf(key), row, size);
    });
  changed.clear();
  await Promise.all([...writes, keep(KEPT, recent, recent.length * 64)]);
}

const restoredListeners = new Set<() => void>();
let restored = 0;
export const restoredCount = () => restored;
export function onScreensRestored(fn: () => void): () => void {
  restoredListeners.add(fn);
  return () => restoredListeners.delete(fn);
}

/** Bring back what an earlier page kept; anything this page already showed is newer and stays. */
export async function restoreScreens(): Promise<void> {
  const keys = (await kept<string[]>(KEPT)) ?? [];
  const rows = await Promise.all(keys.map((key) => kept<KeptTerminal>(entryOf(key))));
  const shown = [...screens];
  for (const row of rows) {
    if (!row?.screen || screens.has(row.key)) continue;
    screens.set(row.key, row.screen);
    if (row.history && !histories.has(row.key)) histories.set(row.key, row.history);
  }
  // What this page showed is the most recent, whatever was restored after it.
  for (const [key, frame] of shown) {
    screens.delete(key);
    screens.set(key, frame);
  }
  restored++;
  for (const fn of restoredListeners) fn();
}

/** A terminal as it was last seen, its whole kept history above it, whatever size it was drawn at: without a
 *  connection there is no better one coming. It reserves no room for lines that are not here. */
export function recallWhole(sessionId: string, wsPath: string): LiveFrame | undefined {
  const key = screenKey(sessionId, wsPath);
  const screen = screens.get(key);
  if (!screen) return undefined;
  const { frame } = mergeFrame(histories.get(key) ?? null, screen);
  const lines = frame.lines ?? frame.content.replace(/\n$/, "").split("\n");
  return { ...frame, lines, history: Math.max(0, lines.length - frame.rows), cursor: null };
}

/** What a reload does to this memory. */
export function forgetPageOnly() {
  clearTimeout(keepTimer);
  keepTimer = undefined;
  changed.clear();
  screens.clear();
  lastPrefetch.clear();
  histories.clear();
  grids.clear();
}

/** At sign-out, on the page and on the device. */
export function forgetAllScreens(): Promise<void> {
  forgetPageOnly();
  return forgetKept();
}
