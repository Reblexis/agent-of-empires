import { useEffect, useState, useSyncExternalStore } from "react";
import { useServerDown } from "../lib/connectionState";
import { onWaitingChange, waitingRows, type Waiting } from "../lib/waitingQueue";

/** On a good connection a message leaves before this, and no row flashes up for it. */
const SHOW_AFTER_MS = 1_500;

/** The messages kept on this device, and which of them have waited long enough to show by themselves: all of them
 *  when the caller knows there is no connection. */
export function useWaiting(offline = false): { rows: readonly Waiting[]; shown: readonly Waiting[] } {
  const rows = useSyncExternalStore(onWaitingChange, waitingRows);
  const down = useServerDown() || offline;
  const [now, setNow] = useState(() => Date.now());
  const late = (r: Waiting) => down || r.state === "refused" || now - Date.parse(r.at) >= SHOW_AFTER_MS;
  const next = Math.min(...rows.filter((r) => !late(r)).map((r) => Date.parse(r.at) + SHOW_AFTER_MS));
  useEffect(() => {
    if (next === Infinity) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  return { rows, shown: rows.filter(late) };
}
