import { useSyncExternalStore } from "react";

// Poll ordinals: a read is trusted as post-save truth only if it started after the save was acknowledged.
let started = 0;
let applied = 0;
const listeners = new Set<() => void>();

export const beginRead = () => ++started;
// Register at save completion, before React can defer the pending setting's subscription.
let requestedAfter: number | null = null;
export function requestPostSaveRead() {
  requestedAfter = started;
  return started;
}

export const readRequested = () => requestedAfter !== null;

export function markReadApplied(n: number) {
  if (requestedAfter !== null && n > requestedAfter) requestedAfter = null;
  applied = n;
  listeners.forEach((l) => l());
}

/** Ordinal of the latest session read published for pending saves; 0 and no subscription while inactive. */
export function useAppliedRead(active: boolean) {
  return useSyncExternalStore(
    (l) => {
      if (!active) return () => {};
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => (active ? applied : 0),
  );
}
