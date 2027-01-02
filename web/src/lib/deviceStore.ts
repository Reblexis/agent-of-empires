/** What the dashboard last knew, kept on the device so it opens without a connection
 *  (docs/guides/web/dashboard.md, "What is kept on the device"). Best effort: every failure means "not kept". */

const DB_NAME = "aoe-last-known";
const STORE = "kept";
/** Of all entries together; the oldest go first. */
export const MAX_KEPT_CHARS = 20_000_000;

interface Kept {
  at: number;
  size: number;
  value: unknown;
}

let opened: Promise<IDBDatabase> | null = null;
/** Raised by a sign-out, so a write that was already on its way cannot bring anything back. */
let era = 0;

function db(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("indexedDB unavailable"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      req.result.onclose = () => (opened = null);
      resolve(req.result);
    };
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  });
  opened.catch(() => (opened = null));
  return opened;
}

/** Resolves when the whole transaction is on the device. */
async function within(mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<void> {
  const tx = (await db()).transaction(STORE, mode);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("indexedDB transaction failed"));
    work(tx.objectStore(STORE));
  });
}

/** Keep `value` under `key`; `size` is its length in characters. */
export async function keep(key: string, value: unknown, size: number): Promise<void> {
  const mine = era;
  try {
    await db();
    if (mine !== era) return;
    await within("readwrite", (store) => {
      store.put({ at: Date.now(), size, value } satisfies Kept, key);
      const sizes: { key: IDBValidKey; at: number; size: number }[] = [];
      let total = 0;
      store.openCursor().onsuccess = (e) => {
        const cursor = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (cursor) {
          const row = cursor.value as Kept;
          sizes.push({ key: cursor.key, at: row.at, size: row.size });
          total += row.size;
          cursor.continue();
          return;
        }
        sizes.sort((a, b) => a.at - b.at);
        for (const row of sizes) {
          if (total <= MAX_KEPT_CHARS) return;
          store.delete(row.key);
          total -= row.size;
        }
      };
    });
  } catch {
    // Not kept.
  }
}

export async function kept<T>(key: string): Promise<T | null> {
  try {
    let row: Kept | undefined;
    await within("readonly", (store) => {
      const req = store.get(key) as IDBRequest<Kept | undefined>;
      req.onsuccess = () => (row = req.result);
    });
    return (row?.value as T | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function forgetKept(): Promise<void> {
  era++;
  try {
    await within("readwrite", (store) => store.clear());
  } catch {
    // Nothing kept.
  }
}
