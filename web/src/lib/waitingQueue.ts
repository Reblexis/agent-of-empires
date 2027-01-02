import { answerMessage } from "./forYou";
import { safeGetItem, safeRemoveItem, safeSetItem } from "./safeStorage";

/** What the user sent and the server has not confirmed, kept on the device and sent by itself
 *  (docs/guides/web/dashboard.md, "Without a connection"). */
export interface Waiting {
  /** The same on every try, so the server delivers it once. */
  id: string;
  kind: "message" | "answer" | "terminal";
  session_id: string;
  /** His words; an answer names its card only on the way out. */
  text: string;
  at: string;
  /** When the first try started. From then on it may have arrived, so the words are fixed. */
  tried_at?: string;
  /** `refused`: the server said no; the words stay until the user decides. */
  state: "waiting" | "refused";
  why?: string;
  /** An answer's card. */
  card?: { posted_at: string; line: string; n: number; html_revision?: string };
}

export interface Taken {
  done: true;
  stage?: "queued" | "sent" | "received" | "unknown";
  digest?: string;
}

export type SendResult =
  | Taken
  /** The server knows the id and cannot tell whether the session got it. */
  | { unconfirmed: true }
  /** The server answered no. */
  | { refused: string }
  /** No answer, or one that says nothing about the message: try the same id again. */
  | { again: true };

const KEY = "aoe.waiting";
const RETRY_MS = [1_000, 2_000, 5_000, 10_000];
/** A half-dead connection never answers; the next try carries the same id, so giving up is safe. */
const TRY_MS = 15_000;
/** An earlier try may still be on its way through the server for this long. */
const SETTLE_MS = 60_000;
export const UNCONFIRMED = "unconfirmed";
/** Where For you kept unsent messages before this queue. */
const OLD_OUTBOX = "aoe.forYouOutbox";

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
    rows.some((r) => r.id === row.id) ? rows : [...rows, { ...row, at: new Date().toISOString(), state: "waiting" }],
  );
  if (kept) kick();
  return kept;
}

/** Take a message out of the queue, to change it or to drop it. Null once a try has started, unless the server
 *  refused it. */
export function takeBack(id: string): Waiting | null {
  const row = waitingRows().find((r) => r.id === id);
  if (!row || (row.tried_at && row.state !== "refused")) return null;
  return change((rows) => rows.filter((r) => r.id !== id)) ? row : null;
}

/** Send a refused message again because the user asked. An id the server already knows would be ignored, and a card
 *  that is closed takes no answer: the words then go as a message that names the card. */
export function resend(id: string, newId: string): void {
  change((rows) =>
    rows.map((r): Waiting => {
      if (r.id !== id || r.state !== "refused") return r;
      const fresh = { ...r, state: "waiting" as const, why: undefined, tried_at: undefined };
      if (r.why === UNCONFIRMED) return { ...fresh, id: newId };
      if (r.card && (r.why === "card_closed" || r.why === "form_stale")) {
        return { ...fresh, id: newId, kind: "message", text: answerMessage(r.card.line, r.text), card: undefined };
      }
      return fresh;
    }),
  );
  kick();
}

export function clearWaiting(): void {
  change((rows) => (rows.length ? [] : rows));
}

export interface Sender {
  /** Whether the server answers now. Asked before a try starts, so without a connection the words stay changeable. */
  ready: () => Promise<boolean>;
  send: (row: Waiting) => Promise<SendResult>;
}

let sender: Sender | null = null;
const delivered = new Set<(row: Waiting, result: Taken) => void>();

/** Told of each message as the server takes it. */
export function onDelivered(fn: (row: Waiting, result: Taken) => void): () => void {
  delivered.add(fn);
  return () => delivered.delete(fn);
}

function adoptOldOutbox(): void {
  const raw = safeGetItem(OLD_OUTBOX);
  if (raw === null) return;
  try {
    const old = JSON.parse(raw) as { id: string; session_id: string; text: string; sent_at: string; state: string }[];
    const kept = change((rows) => [
      ...old
        .filter((o) => o?.id && o.session_id && o.text && !rows.some((r) => r.id === o.id))
        .map((o): Waiting => ({
          id: o.id,
          kind: "message",
          session_id: o.session_id,
          text: o.text,
          at: o.sent_at,
          tried_at: o.sent_at,
          state: o.state === "failed" ? "refused" : "waiting",
        })),
      ...rows,
    ]);
    if (!kept) return;
  } catch {
    // Unreadable: nothing in it can be sent.
  }
  safeRemoveItem(OLD_OUTBOX);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let again = false;
let misses = 0;

function tryOnce(send: Sender["send"], row: Waiting): Promise<SendResult> {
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

function refuse(id: string, why: string): void {
  change((rows) => rows.map((r) => (r.id === id ? { ...r, state: "refused", why } : r)));
}

async function drain(): Promise<void> {
  const blocked = new Set<string>();
  const seen = new Set<string>();
  for (;;) {
    const by = sender;
    const next = waitingRows().find((r) => r.state === "waiting" && !seen.has(r.id) && !blocked.has(r.session_id));
    if (!by || !next) return;
    if (!(await by.ready().catch(() => false))) {
      misses++;
      return;
    }
    seen.add(next.id);
    // Saved first: a page closed during the try must not offer the words for change afterwards. When it cannot be
    // saved, nothing is sent.
    const now = new Date().toISOString();
    if (!change((rows) => rows.map((r) => (r.id === next.id ? { ...r, tried_at: r.tried_at ?? now } : r)))) {
      blocked.add(next.session_id);
      misses++;
      continue;
    }
    // Read again: the words may have been changed or taken back in another tab.
    const row = waitingRows().find((r) => r.id === next.id);
    if (!row) continue;
    const result = await tryOnce(by.send, row);
    if ("done" in result) {
      misses = 0;
      change((rows) => rows.filter((r) => r.id !== row.id));
      for (const fn of delivered) fn(row, result);
    } else if ("refused" in result) {
      misses = 0;
      refuse(row.id, result.refused);
    } else if ("unconfirmed" in result && Date.now() - Date.parse(row.tried_at ?? now) >= SETTLE_MS) {
      misses = 0;
      refuse(row.id, UNCONFIRMED);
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
export function startSending(by: Sender): () => void {
  sender = by;
  adoptOldOutbox();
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
