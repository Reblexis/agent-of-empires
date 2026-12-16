// Display helpers for the Input tab (docs/guides/agent-input.md).

import type { AgentInput } from "./api";

/** The first meaningful line of a folded input, without wrapper tags. */
export function previewOf(input: AgentInput): string {
  let text = input.text;
  if (input.source === "notification") text = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1] ?? text;
  const line =
    text
      .replace(/<\/?[\w-]+[^>]*>/g, "\n")
      .split("\n")
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .find((l) => l.length > 0) ?? "";
  const clause = /^(.{12,}?[.;:!?])(\s|$)/.exec(line)?.[1] ?? line;
  return clause.length > 72 ? clause.slice(0, 71) + "…" : clause;
}
