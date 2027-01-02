import { forgetAllScreens } from "./screenCache";
import { safeGetItem, safeRemoveItem, safeSetItem } from "./safeStorage";
import { clearWaiting, waitingRows } from "./waitingQueue";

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

const HIS_WORDS = ["aoe.forYouDraft.", "aoe.forYouReceipts.", "aoe.forYouWrite", "aoe.formDraft."];

/** After a sign-out by the user nothing he wrote or read stays on the device. */
export async function forgetDevice(): Promise<void> {
  clearWaiting();
  for (const key of Object.keys(localStorage)) {
    if (HIS_WORDS.some((prefix) => key.startsWith(prefix))) safeRemoveItem(key);
  }
  await forgetAllScreens();
  if ("caches" in window) {
    const keys = await caches.keys().catch(() => []);
    await Promise.all(keys.map((key) => caches.delete(key)));
  }
}

const SIGNED_OUT = "aoe.signedOut";

/** Whether the server last said this device is signed out: without a connection what is kept then stays hidden. */
export const wasSignedOut = () => safeGetItem(SIGNED_OUT) === "1";

export function noteSignedIn(signedIn: boolean): void {
  if (signedIn) safeRemoveItem(SIGNED_OUT);
  else safeSetItem(SIGNED_OUT, "1");
}
