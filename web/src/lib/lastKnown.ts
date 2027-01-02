import { keep, kept } from "./deviceStore";

/** How long a list may take before the kept one shows: a slow connection counts as none. */
export const SLOW_MS = 1_500;
const KEEP_EVERY_MS = 10_000;
const lastKept = new Map<string, number>();

/** Keep a list the server just sent, at most every 10 seconds. */
export function keepList(key: "sessions" | "for-you", value: unknown, now = Date.now()): void {
  if (now - (lastKept.get(key) ?? Number.NEGATIVE_INFINITY) < KEEP_EVERY_MS) return;
  lastKept.set(key, now);
  void keep(key, value, JSON.stringify(value).length);
}

export const keptList = <T>(key: "sessions" | "for-you") => kept<T>(key);

/** The first answer to `read`, and the kept list when that answer is missing or slow. */
export async function firstOrKept<T>(key: "sessions" | "for-you", read: Promise<T | null>, show: (old: T) => void) {
  let slow: ReturnType<typeof setTimeout>;
  const answer = await Promise.race([
    read,
    new Promise<null>((resolve) => {
      slow = setTimeout(() => resolve(null), SLOW_MS);
    }),
  ]);
  clearTimeout(slow!);
  if (answer) return;
  const old = await keptList<T>(key);
  if (old) show(old);
}
