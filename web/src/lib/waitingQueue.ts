import { safeGetItem, safeSetItem } from "./safeStorage";

/** What the user sent and the server has not confirmed, kept on the device and sent by itself
 *  (docs/guides/web/dashboard.md, "Without a connection"). */
export interface Waiting {
  /** The same on every try, so the server delivers it once. */
  id: string;
  kind: "message" | "answer" | "terminal";
  session_id: string;
  text: string;
  at: string;
  /** Once a try has started it may have arrived, so the words are fixed. */
  tried: boolean;
  /** `refused`: the server said no; the words stay until the user decides. */
  state: "waiting" | "refused";
  why?: string;
  /** An answer's card. */
  card?: { posted_at: string; line: string; html_revision?: string };
}

export type SendResult =
  | { done: true }
  /** The server answered no. */
  | { refused: string }
  /** No answer, or one that says nothing about the message: try the same id again. */
  | { again: true };

const KEY = "aoe.waiting";
const RETRY_MS = [1_000, 2_000, 5_000, 10_000];
/** A half-dead connection never answers; the next try carries the same id, so giving up is safe. */
const TRY_MS = 15_000;

const listeners = new Set<() => void>();
let snapshot: { raw: string | null; rows: readonly Waiting[] } = { raw: null, rows: [] };

/** Read from the device each time, so every tab sees one queue; the same array while nothing changed. */
export function waitingRows(): readonly Waiting[] {
  const raw = safeGetItem(KEY);
  if (raw === snapshot.raw) return snapshot.rows;
  let rows: Waiting[] = [];
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(parsed)) {
      rows = parsed.filter(
        (r: Waiting) => typeof r?.id === "string" && typeof r.session_id === "string" && typeof r.text === "string",
      );
    }
  } catch {
    // Unreadable: nothing in it can be sent.
  }
  snapshot = { raw, rows };
  return rows;
}

function change(apply: (rows: readonly Waiting[]) => readonly Waiting[]): boolean {
  const rows = waitingRows();
  const next = apply(rows);
  if (next === rows) return true;
  // An empty queue is stored too: a missing key and a full device must not look alike.
  if (!safeSetItem(KEY, JSON.stringify(next))) return false;
  for (const fn of listeners) fn();
  return true;
}

export function onWaitingChange(fn: () => void): () => void {
  const other = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) fn();
  };
  listeners.add(fn);
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", other);
  };
}

/** Keep a message before anything is sent. False when the device has no room: the caller keeps the words. */
export function enqueue(row: Pick<Waiting, "id" | "kind" | "session_id" | "text" | "card">): boolean {
  const kept = change((rows) =>
    rows.some((r) => r.id === row.id)
      ? rows
      : [...rows, { ...row, at: new Date().toISOString(), tried: false, state: "waiting" }],
  );
  if (kept) kick();
  return kept;
}

/** Change a message no try has started for, or one the server refused. False when it is too late. */
export function editWaiting(id: string, text: string): boolean {
  let edited = false;
  change((rows) =>
    rows.map((r) => {
      if (r.id !== id || (r.tried && r.state !== "refused")) return r;
      edited = true;
      return { ...r, text };
    }),
  );
  return edited;
}

/** Take a message back; the same limits as a change. */
export function takeBack(id: string): boolean {
  const row = waitingRows().find((r) => r.id === id);
  if (!row || (row.tried && row.state !== "refused")) return false;
  return change((rows) => rows.filter((r) => r.id !== id));
}

/** A refused answer goes out as a message of its own, under a new id. */
export function sendAsMessage(id: string, newId: string): void {
  change((rows) =>
    rows.map((r) =>
      r.id === id && r.state === "refused"
        ? { ...r, id: newId, kind: "message", card: undefined, tried: false, state: "waiting", why: undefined }
        : r,
    ),
  );
  kick();
}

export function clearWaiting(): void {
  change((rows) => (rows.length ? [] : rows));
}

let sender: ((row: Waiting) => Promise<SendResult>) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let again = false;
let misses = 0;

function tryOnce(send: (row: Waiting) => Promise<SendResult>, row: Waiting): Promise<SendResult> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => resolve({ again: true }), TRY_MS);
    void send(row)
      .catch((): SendResult => ({ again: true }))
      .then((result) => {
        clearTimeout(limit);
        resolve(result);
      });
  });
}

/** One tab sends at a time. Without the lock API the server's check of the id still keeps a message single. */
function alone(work: () => Promise<void>): Promise<void> {
  const locks = (navigator as { locks?: LockManager }).locks;
  return locks ? locks.request(KEY, work) : work();
}

async function drain(): Promise<void> {
  const blocked = new Set<string>();
  const seen = new Set<string>();
  for (;;) {
    const send = sender;
    const next = waitingRows().find((r) => r.state === "waiting" && !seen.has(r.id) && !blocked.has(r.session_id));
    if (!send || !next) return;
    seen.add(next.id);
    // Saved first: a page closed during the try must not offer the words for change afterwards. When it cannot be
    // saved, nothing is sent.
    if (!change((rows) => rows.map((r) => (r.id === next.id ? { ...r, tried: true } : r)))) {
      blocked.add(next.session_id);
      misses++;
      continue;
    }
    // Read again: the words may have been changed or taken back in another tab.
    const row = waitingRows().find((r) => r.id === next.id);
    if (!row) continue;
    const result = await tryOnce(send, row);
    if ("done" in result) {
      misses = 0;
      change((rows) => rows.filter((r) => r.id !== row.id));
    } else if ("refused" in result) {
      misses = 0;
      change((rows) => rows.map((r) => (r.id === row.id ? { ...r, state: "refused", why: result.refused } : r)));
    } else {
      // Order holds within a session, so its later messages wait for this one.
      blocked.add(row.session_id);
      misses++;
    }
  }
}

/** Try now: something was queued, the server is back, or the page is shown again. */
export function kick(): void {
  if (!sender) return;
  clearTimeout(timer);
  if (running) {
    again = true;
    return;
  }
  running = true;
  void alone(drain)
    .catch(() => {
      misses++;
    })
    .finally(() => {
      running = false;
      if (again) {
        again = false;
        kick();
      } else if (sender && waitingRows().some((r) => r.state === "waiting")) {
        timer = setTimeout(kick, RETRY_MS[Math.min(Math.max(misses, 1), RETRY_MS.length) - 1]);
      }
    });
}

/** Send from this page for as long as the user is signed in. */
export function startSending(send: (row: Waiting) => Promise<SendResult>): () => void {
  sender = send;
  const shown = () => {
    if (!document.hidden) kick();
  };
  window.addEventListener("online", kick);
  document.addEventListener("visibilitychange", shown);
  kick();
  return () => {
    sender = null;
    misses = 0;
    clearTimeout(timer);
    window.removeEventListener("online", kick);
    document.removeEventListener("visibilitychange", shown);
  };
}
