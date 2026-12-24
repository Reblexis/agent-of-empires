/* eslint-disable no-control-regex -- this file's whole job is to match ESC sequences */
// ANSI SGR and OSC 8 hyperlink parser for tool output and the live terminal. One pass carries style and link target as a single state.

const ANY_CSI = /\[[\d;?]*[a-zA-Z]/g;

// CSI (`m` is SGR, other final bytes dropped) or OSC terminated by BEL/ST (code 8 is a hyperlink, other codes dropped with their payload).
const TOKEN = /\[([\d;?]*)([a-zA-Z])|\]([0-9]+)(?:;([^\x07]*))?(?:\\|\x07)/g;

export interface AnsiStyle {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

export interface AnsiSegment {
  text: string;
  style: AnsiStyle;
  url?: string;
}

/** What can outlive a line: tmux resets style only on change, and links span lines. */
export interface AnsiState {
  style: AnsiStyle;
  url?: string;
}

// A real sequence, not just a quoted `ESC [` prefix, so markdown still reaches Shiki. Hyperlink-only output counts.
const HAS_ANSI = /\[[\d;?]*[a-zA-Z]|\][0-9]+(?:;[^\x07]*)?(?:\\|\x07)/;

export function hasAnsi(text: string): boolean {
  return HAS_ANSI.test(text);
}

const ANY_OSC = /\x1b\][0-9]+(?:;[^\x07\x1b]*)?(?:\x1b\\|\x07)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANY_OSC, "").replace(ANY_CSI, "");
}

/** Keep only the text after the last `\r` in each line so progress bars show their final state; CRLF is preserved. */
export function collapseCarriageReturns(text: string): string {
  if (text.indexOf("\r") < 0) return text;
  return text
    .split("\n")
    .map((line) => {
      const hadCrlf = line.endsWith("\r");
      const body = hadCrlf ? line.slice(0, -1) : line;
      const idx = body.lastIndexOf("\r");
      const collapsed = idx >= 0 ? body.slice(idx + 1) : body;
      return hadCrlf ? `${collapsed}\r` : collapsed;
    })
    .join("\n");
}

/** Standard 16-color palette (VS Code dark+ approximation). */
const BASE16 = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
];

/** CSS colour of basic colour `i`. A dashboard look may re-value it through `--look-ansi-<i>` on the terminal's
 *  ground; without a look the variable is unset and the standard colour paints. */
export function ansi16(i: number): string {
  return `var(--look-ansi-${i}, ${BASE16[i]})`;
}

/** SGR code to colour: `base` is 30 or 40 for the normal eight, `bright` 90 or 100 for the bright eight. */
function sgrTable(base: number, bright: number): Record<number, string> {
  const table: Record<number, string> = {};
  for (let i = 0; i < 8; i++) {
    table[base + i] = ansi16(i);
    table[bright + i] = ansi16(i + 8);
  }
  return table;
}
const FG = sgrTable(30, 90);
const BG = sgrTable(40, 100);

function palette256(n: number): string {
  if (n < 16) return ansi16(n);
  if (n < 232) {
    const i = n - 16;
    const r = Math.floor(i / 36) * 51;
    const g = Math.floor((i % 36) / 6) * 51;
    const b = (i % 6) * 51;
    return `rgb(${r}, ${g}, ${b})`;
  }
  const v = (n - 232) * 10 + 8;
  return `rgb(${v}, ${v}, ${v})`;
}

function applySgr(style: AnsiStyle, params: number[]): AnsiStyle {
  if (params.length === 0) return {};
  const next: AnsiStyle = { ...style };
  let i = 0;
  while (i < params.length) {
    const c = params[i];
    if (c === 0) {
      for (const k of Object.keys(next) as (keyof AnsiStyle)[]) {
        delete next[k];
      }
      i++;
    } else if (c === 1) {
      next.bold = true;
      i++;
    } else if (c === 2) {
      next.dim = true;
      i++;
    } else if (c === 3) {
      next.italic = true;
      i++;
    } else if (c === 4) {
      next.underline = true;
      i++;
    } else if (c === 7) {
      next.inverse = true;
      i++;
    } else if (c === 22) {
      delete next.bold;
      delete next.dim;
      i++;
    } else if (c === 23) {
      delete next.italic;
      i++;
    } else if (c === 24) {
      delete next.underline;
      i++;
    } else if (c === 27) {
      delete next.inverse;
      i++;
    } else if (c === 39) {
      delete next.fg;
      i++;
    } else if (c === 49) {
      delete next.bg;
      i++;
    } else if (c !== undefined && FG[c]) {
      next.fg = FG[c];
      i++;
    } else if (c !== undefined && BG[c]) {
      next.bg = BG[c];
      i++;
    } else if (c === 38 || c === 48) {
      // 38;5;n (256-color) or 38;2;r;g;b (truecolor).
      const target: "fg" | "bg" = c === 38 ? "fg" : "bg";
      const mode = params[i + 1];
      if (mode === 5) {
        next[target] = palette256(params[i + 2] ?? 0);
        i += 3;
      } else if (mode === 2) {
        next[target] = `rgb(${params[i + 2] ?? 0}, ${params[i + 3] ?? 0}, ${params[i + 4] ?? 0})`;
        i += 5;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return next;
}

/** Resumable core of [`parseAnsi`], threading style and link state across lines. */
export function parseAnsiFrom(text: string, initial: AnsiState): { segs: AnsiSegment[]; exit: AnsiState } {
  const clean = collapseCarriageReturns(text);
  const segs: AnsiSegment[] = [];
  let last = 0;
  let style: AnsiStyle = { ...initial.style };
  let url = initial.url;
  // A dropped sequence leaves the state untouched, so surrounding text stays one span.
  let restyled = true;
  const emit = (chunk: string) => {
    if (chunk.length === 0) return;
    const prev = segs[segs.length - 1];
    if (!restyled && prev) {
      prev.text += chunk;
      return;
    }
    segs.push({ text: chunk, style: { ...style }, url });
    restyled = false;
  };
  for (const m of clean.matchAll(TOKEN)) {
    const idx = m.index ?? 0;
    emit(clean.slice(last, idx));
    last = idx + m[0].length;
    if (m[2] !== undefined) {
      if (m[2] !== "m") continue;
      const raw = m[1] ?? "";
      style = applySgr(style, raw === "" ? [] : raw.split(";").map((n) => Number(n)));
      restyled = true;
      continue;
    }
    if (m[3] !== "8") continue;
    const payload = m[4] ?? "";
    const sep = payload.indexOf(";");
    // An empty URI closes the link; a second open retargets; an unclosed link runs to the end.
    url = (sep >= 0 ? payload.slice(sep + 1) : "") || undefined;
    restyled = true;
  }
  emit(clean.slice(last));
  return { segs, exit: { style, url } };
}

export function parseAnsi(text: string): AnsiSegment[] {
  return parseAnsiFrom(text, { style: {} }).segs;
}
