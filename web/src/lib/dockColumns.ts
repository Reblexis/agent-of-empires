import type { DockGroupView } from "../components/DockGroups";
import { MIN_COLUMN_WIDTH } from "./paneLayout";

/** A column with no width of its own, before the last (which takes what is left). */
export const DEFAULT_COLUMN_WIDTH = 320;
/** A folded column's strip. */
export const COLLAPSED_COLUMN_WIDTH = 32;
export const DIVIDER_WIDTH = 5;

/** The room a right dock's columns need side by side: each fixed column's width, the last one's minimum, the
 *  strips of folded ones, and the bars between them. */
export function columnsWidth(groups: DockGroupView[]): number {
  const open = groups.filter((g) => !g.collapsed);
  const lastOpen = open[open.length - 1];
  return groups.reduce(
    (sum, g, i) =>
      sum +
      (i > 0 ? DIVIDER_WIDTH : 0) +
      (g.collapsed ? COLLAPSED_COLUMN_WIDTH : g === lastOpen ? MIN_COLUMN_WIDTH : (g.width ?? DEFAULT_COLUMN_WIDTH)),
    0,
  );
}
