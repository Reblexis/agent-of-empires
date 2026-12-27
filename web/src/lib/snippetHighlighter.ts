import { getSharedHighlighter, registerCustomTheme, type DiffsHighlighter, type ThemedToken } from "@pierre/diffs";
import { bundledLanguages } from "shiki";
import { CHARTER_PAPER_THEME } from "./look";
// Shiki's bundled theme registry, used to validate names before `getSharedHighlighter` throws on them.
import { bundledThemes, type BundledTheme } from "shiki/themes";

/** Appearance-matched fallbacks for a `shiki_theme` Shiki doesn't ship. */
export const DEFAULT_SHIKI_THEME = "github-dark";
export const DEFAULT_SHIKI_THEME_LIGHT = "github-light";

export function fallbackShikiTheme(appearance: "dark" | "light" | undefined): string {
  return appearance === "light" ? DEFAULT_SHIKI_THEME_LIGHT : DEFAULT_SHIKI_THEME;
}

/** Code on Charter's paper: GitHub's high-contrast light theme with its comment grey darkened, because that grey
 *  drops under 4.5:1 on the tinted grounds of added and removed lines. */
const CHARTER_PAPER_BASE: BundledTheme = "github-light-high-contrast";
const CHARTER_PAPER_BASE_COMMENT = "#66707b";
/** Same value as `--look-paper-low` in charter-tokens.css; charterContrast.test.ts keeps the two equal. */
export const CHARTER_PAPER_COMMENT = "#59584f";

export async function charterPaperTheme() {
  const base = (await bundledThemes[CHARTER_PAPER_BASE]()).default;
  return {
    ...base,
    name: CHARTER_PAPER_THEME,
    tokenColors: base.tokenColors?.map((rule) =>
      rule.settings.foreground?.toLowerCase() === CHARTER_PAPER_BASE_COMMENT
        ? { ...rule, settings: { ...rule.settings, foreground: CHARTER_PAPER_COMMENT } }
        : rule,
    ),
  };
}
registerCustomTheme(CHARTER_PAPER_THEME, charterPaperTheme);

/** `Object.hasOwn`, so an arbitrary name cannot reach an inherited property. */
function isKnownTheme(name: string): boolean {
  return name === CHARTER_PAPER_THEME || Object.hasOwn(bundledThemes, name);
}

const warnedUnknownThemes = new Set<string>();

/** Warn once per unknown id, not per render. */
function warnUnknownTheme(name: string): void {
  if (warnedUnknownThemes.has(name)) return;
  warnedUnknownThemes.add(name);
  console.warn(`shiki_theme "${name}" is not a theme Shiki bundles; falling back.`);
}

export function resolveSnippetTheme(name: string, appearance?: "dark" | "light"): string {
  if (!isKnownTheme(name)) {
    warnUnknownTheme(name);
    return fallbackShikiTheme(appearance);
  }
  return name;
}

/** Hints whose extension is not already a Shiki id or alias. */
const EXT_ALIASES: Record<string, string> = {
  h: "c",
  hpp: "cpp",
  cc: "cpp",
  htm: "html",
  svg: "xml",
  ex: "elixir",
  exs: "elixir",
  hrl: "erlang",
  ml: "ocaml",
  mli: "ocaml",
};

/** Fence aliases Shiki's own alias table doesn't cover. */
const FENCE_ALIASES: Record<string, string> = {
  golang: "go",
  cplusplus: "cpp",
  "bash-session": "bash",
  terminal: "bash",
};

const FILENAME_TO_LANG: Record<string, string> = {
  Dockerfile: "dockerfile",
  Makefile: "make",
  makefile: "make",
  CMakeLists: "cmake",
};

function isBundledLanguage(id: string): id is keyof typeof bundledLanguages {
  return Object.hasOwn(bundledLanguages, id);
}

/** Own-property lookup, so a hint like `constructor` misses. */
function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Null for a hint Shiki doesn't recognise; never returns an id that would make `getSharedHighlighter` throw. */
export function langIdForHint(hint: string): string | null {
  const byFilename = lookup(FILENAME_TO_LANG, hint);
  if (byFilename) return byFilename;
  const lower = hint.toLowerCase();
  const canonical = lookup(FENCE_ALIASES, lower) ?? lookup(EXT_ALIASES, lower) ?? lower;
  return isBundledLanguage(canonical) ? canonical : null;
}

/** Filename overrides (Dockerfile, Makefile) beat the extension. */
export function langHintForPath(filePath: string): string {
  const basename = filePath.split("/").pop() ?? filePath;
  const nameNoExt = basename.split(".")[0] ?? "";
  if (lookup(FILENAME_TO_LANG, nameNoExt)) return nameNoExt;
  if (lookup(FILENAME_TO_LANG, basename)) return basename;
  return basename.includes(".") ? (basename.split(".").pop() ?? "") : "";
}

interface SnippetHighlightOpts {
  langHint: string;
  theme: string;
  appearance?: "dark" | "light";
}

interface ResolvedSnippetHighlighter {
  highlighter: DiffsHighlighter;
  langId: string;
  theme: string;
}

/** The shared highlighter (also used by `@pierre/diffs`), or null for an unrecognised language. */
export async function getSnippetHighlighter(opts: SnippetHighlightOpts): Promise<ResolvedSnippetHighlighter | null> {
  const langId = langIdForHint(opts.langHint);
  if (!langId) return null;
  const theme = resolveSnippetTheme(opts.theme, opts.appearance);
  const highlighter = await getSharedHighlighter({ themes: [theme], langs: [langId] });
  return { highlighter, langId, theme };
}

/** Null for an unrecognised language, so the caller renders plain text. */
export async function highlightSnippet(code: string, opts: SnippetHighlightOpts): Promise<string | null> {
  const resolved = await getSnippetHighlighter(opts);
  if (!resolved) return null;
  return resolved.highlighter.codeToHtml(code, { lang: resolved.langId, theme: resolved.theme });
}

export type { ThemedToken };
