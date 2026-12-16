import { useEffect, useState } from "react";
import { type ForAgentQueue, getForAgent } from "./api";

const POLL_MS = 3000;

/** Every For agent queue with open items, refreshed while the For you tab is mounted. */
export function useForAgent(): { queues: ForAgentQueue[] | null; now: number } {
  const [state, setState] = useState<{ queues: ForAgentQueue[] | null; now: number }>(() => ({
    queues: null,
    now: Date.now(),
  }));
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const response = await getForAgent(ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (response) setState({ queues: response.queues, now: Date.now() });
      timer = setTimeout(() => void refresh(), POLL_MS);
    }
    void refresh();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, []);
  return state;
}
