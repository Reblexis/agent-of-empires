// The dashboard look: a web-only restyle layered over the resolved theme. "today" leaves the theme untouched.

import { THEME_CHANGED_EVENT, readCachedResolvedTheme } from "./theme";

export type Look = "today" | "charter";
export type LookTonePref = "auto" | "day" | "evening";
export type LookTone = "day" | "evening";
/** Ground of the live terminal under Charter by day: its own dark ground, or paper like the page. */
export type LookTerminal = "dark" | "light";

/** Code theme of Charter on paper; registered in snippetHighlighter.ts. */
export const CHARTER_PAPER_THEME = "charter-paper";

export const LOOK_CHANGED_EVENT = "aoe:look-changed";

/** Evening starts at 19:00 and ends at 07:00 local time. */
const EVENING_START_HOUR = 19;
const EVENING_END_HOUR = 7;

export function normalizeLook(value: unknown): Look {
  return value === "charter" ? "charter" : "today";
}

/** Paper by default: thin or small light type on dark blurs. */
export const DEFAULT_LOOK_TONE: LookTonePref = "day";

export function normalizeLookTonePref(value: unknown): LookTonePref {
  return value === "auto" || value === "evening" || value === "day" ? value : DEFAULT_LOOK_TONE;
}

export function normalizeLookTerminal(value: unknown): LookTerminal {
  return value === "light" ? "light" : "dark";
}

/** The paper terminal re-values every colour an agent sends with CSS relative colours; a browser without them
 *  would show colours made for a dark ground on paper, so there the terminal keeps its dark ground. */
const RELATIVE_COLOR = "oklch(from red l c h)";

export function lightTerminalApplies(term: LookTerminal, tone: LookTone): boolean {
  return term === "light" && tone === "day" && (globalThis.CSS?.supports?.("color", RELATIVE_COLOR) ?? false);
}

export function resolveLookTone(pref: LookTonePref, now: Date): LookTone {
  if (pref !== "auto") return pref;
  const hour = now.getHours();
  return hour >= EVENING_START_HOUR || hour < EVENING_END_HOUR ? "evening" : "day";
}

/** Syntax theme and appearance a look forces; `null` keeps the resolved theme's own. */
export function lookSyntax(look: Look, tone: LookTone): { theme: string; appearance: "dark" | "light" } | null {
  if (look !== "charter") return null;
  return tone === "day"
    ? { theme: CHARTER_PAPER_THEME, appearance: "light" }
    : { theme: "github-dark", appearance: "dark" };
}

export function currentLook(): { look: Look; tone: LookTone } {
  const root = document.documentElement;
  return { look: normalizeLook(root.dataset.look), tone: root.dataset.lookTone === "evening" ? "evening" : "day" };
}

/** Sets the look attributes on <html>; the look stylesheets key every rule on them. */
export function applyLook(
  look: Look,
  tonePref: LookTonePref,
  term: LookTerminal = "dark",
  now: Date = new Date(),
): void {
  const root = document.documentElement;
  const mark = () => `${root.dataset.look ?? ""}/${root.dataset.lookTone ?? ""}/${root.dataset.lookTerm ?? ""}`;
  const before = mark();
  delete root.dataset.lookTerm;
  if (look === "today") {
    delete root.dataset.look;
    delete root.dataset.lookTone;
    root.style.colorScheme = readCachedResolvedTheme()?.appearance ?? "dark";
  } else {
    const tone = resolveLookTone(tonePref, now);
    root.dataset.look = look;
    root.dataset.lookTone = tone;
    root.style.colorScheme = tone === "day" ? "light" : "dark";
    if (lightTerminalApplies(term, tone)) root.dataset.lookTerm = "light";
  }
  if (before === mark()) return;
  window.dispatchEvent(new CustomEvent(LOOK_CHANGED_EVENT));
  // Canvas and iframe consumers re-read the CSS variables on a theme change.
  const theme = readCachedResolvedTheme();
  if (theme) window.dispatchEvent(new CustomEvent(THEME_CHANGED_EVENT, { detail: theme }));
}
