import { useState } from "react";
export interface FollowUp {
  id: string;
  text: string;
  after?: number;
}

export function submissionId() {
  return "aoe-chat-" + crypto.getRandomValues(new Uint32Array(4)).join("-");
}

export function useFollowUps(sessionId: string) {
  const key = "aoe.chat.queue." + sessionId;
  const [items, setItems] = useState<FollowUp[]>(() => {
    try {
      const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      if (Array.isArray(data))
        return data.filter(
          (item) =>
            typeof item?.text === "string" &&
            item.text.trim() &&
            !item.text.trimStart().startsWith("/") &&
            typeof item.id === "string" &&
            item.id.startsWith("aoe-chat-"),
        );
    } catch {
      /* Storage can be disabled. */
    }
    return [];
  });
  const update = (next: FollowUp[]) => {
    setItems(next);
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch {
      /* Keep the queue in memory. */
    }
  };
  return { items, update };
}
