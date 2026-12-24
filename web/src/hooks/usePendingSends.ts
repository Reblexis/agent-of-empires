import { useEffect, useState } from "react";

/** A message on its way to the agent that its history does not show yet. */
export interface PendingSend {
  text: string;
  status: string;
  after: number;
  at: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function saved(key: string): PendingSend[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(data)) return [];
    return data.filter(
      (item) =>
        typeof item?.text === "string" &&
        typeof item.status === "string" &&
        typeof item.after === "number" &&
        Date.now() - item.at < DAY_MS,
    );
  } catch {
    return [];
  }
}

/** Kept in this tab over navigation and reload (docs/guides/web/terminal.md, "Chat"). */
export function usePendingSends(sessionId: string) {
  const key = "aoe.chat.pending." + sessionId;
  const [pending, setPending] = useState(() => saved(key));
  useEffect(() => {
    try {
      if (pending.length) sessionStorage.setItem(key, JSON.stringify(pending));
      else sessionStorage.removeItem(key);
    } catch {
      /* Storage can be disabled. */
    }
  }, [key, pending]);
  return [pending, setPending] as const;
}
