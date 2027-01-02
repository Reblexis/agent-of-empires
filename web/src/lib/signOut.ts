import { waitingRows } from "./waitingQueue";

/** Signing out removes what waits on this device, so it asks first. */
export function confirmSignOut(): boolean {
  const n = waitingRows().length;
  return (
    n === 0 ||
    window.confirm(
      `${n === 1 ? "1 message has" : `${n} messages have`} not been sent yet. Sign out and delete ${n === 1 ? "it" : "them"}?`,
    )
  );
}
