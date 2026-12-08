/** A ```chart block in a For you body (docs/guides/session-for-you.md#pictures-in-an-item). */
export interface ForYouChart {
  title: string | null;
  rows: { label: string; value: number; shown: string }[];
}

const ROW = /^(.+?)\s*[:|=]\s*(-?\d[\d,]*(?:\.\d+)?)\s*(.*)$/;

/** One `label: value` per line, an optional `# title` line; null when no line holds a number,
 *  so a block the session meant as text stays text. */
export function parseChart(source: string): ForYouChart | null {
  let title: string | null = null;
  const rows: ForYouChart["rows"] = [];
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      title ??= line.replace(/^#+\s*/, "") || null;
      continue;
    }
    const m = ROW.exec(line);
    if (!m) continue;
    const value = Number(m[2]!.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const unit = m[3]!.trim();
    rows.push({
      label: m[1]!.trim(),
      value,
      shown: unit ? `${m[2]}${/^[%a-zA-Z]{1,3}$/.test(unit) ? "" : " "}${unit}` : m[2]!,
    });
  }
  return rows.length ? { title, rows } : null;
}

/** How long ago, short: "now", "12m ago", "3h ago", or the date past a day. */
export function ago(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h ago`;
  return new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
}
