// Charter on paper keeps its promises in numbers: every pair of the role ladder stays at its limit, the state
// colours stay apart for colour-blind eyes, and code on paper stays readable on the tinted diff lines.
// The ladder and its limits are documented in docs/development/look-charter.md.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHARTER_PAPER_COMMENT, charterPaperTheme } from "../lib/snippetHighlighter";

type Rgb = [number, number, number];

const css = readFileSync(new URL("./charter-tokens.css", import.meta.url), "utf8");

/** `--look-paper-<role>: #hex` declarations; each role must be declared exactly once. */
function ladder(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, role, hex] of css.matchAll(/--look-paper-([a-z-]+):\s*(#[0-9a-f]{6})\b/gi)) {
    expect(out[role!], `--look-paper-${role} declared twice`).toBeUndefined();
    out[role!] = hex!.toLowerCase();
  }
  return out;
}

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toLinear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (c: Rgb) => 0.2126 * toLinear(c[0]) + 0.7152 * toLinear(c[1]) + 0.0722 * toLinear(c[2]);

/** WCAG contrast ratio. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Machado, Oliveira and Fernandes (2009), severity 1.0, applied in linear RGB.
const CVD: Record<string, number[][]> = {
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function oklab(linear: number[]): number[] {
  const [r, g, b] = linear.map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab distance times 100 as the two colours appear with the given deficiency. */
function seenApart(a: string, b: string, matrix: number[][]): number {
  const see = (hex: string) => {
    const lin = rgb(hex).map(toLinear);
    return oklab(matrix.map((row) => row[0]! * lin[0]! + row[1]! * lin[1]! + row[2]! * lin[2]!));
  };
  const [x, y] = [see(a), see(b)];
  return 100 * Math.hypot(x[0]! - y[0]!, x[1]! - y[1]!, x[2]! - y[2]!);
}

describe("Charter on paper", () => {
  const t = ladder();

  it("keeps every pair of the ladder at its limit", () => {
    // [foreground or mark, ground, least ratio]
    const pairs: [string, string, number][] = [
      // Text: body ink reads at 7:1 or better everywhere it can stand.
      ["high", "sheet", 7],
      ["high", "chrome", 7],
      ["high", "selected", 7],
      ["high", "hover", 7],
      // Small print is one clear step lighter and still text, on every ground it meets.
      ["low", "sheet", 4.5],
      ["low", "chrome", 4.5],
      ["low", "hover", 4.5],
      ["low", "needs-soft", 4.5],
      ["low", "info-soft", 4.5],
      ["on-selected", "selected", 4.5],
      // State colours are used as text and as marks.
      ["needs", "sheet", 4.5],
      ["needs", "chrome", 4.5],
      ["needs", "needs-soft", 4.5],
      ["info", "sheet", 4.5],
      ["info", "chrome", 4.5],
      ["info", "info-soft", 4.5],
      ["yours", "sheet", 4.5],
      ["yours", "chrome", 4.5],
      ["yours", "selected", 4.5],
      ["news", "sheet", 4.5],
      ["news", "chrome", 4.5],
      ["sheet", "yours", 4.5],
      ["sheet", "needs", 4.5],
      ["sheet", "news", 4.5],
      // The edge of an input or a button identifies the control (WCAG 1.4.11).
      ["edge", "sheet", 3],
      ["edge", "chrome", 3],
      // Areas and fills must be seen as different grounds; these steps are what the measured screens showed
      // to be enough beside a bar or a frame.
      ["sheet", "chrome", 1.2],
      ["selected", "chrome", 1.2],
      ["selected", "sheet", 1.4],
      ["hover", "chrome", 1.12],
      ["line", "sheet", 1.6],
      ["line", "chrome", 1.35],
    ];
    for (const [fg, bg, least] of pairs) {
      expect(t[fg], `--look-paper-${fg}`).toBeDefined();
      expect(t[bg], `--look-paper-${bg}`).toBeDefined();
      const ratio = contrast(t[fg]!, t[bg]!);
      expect(ratio, `${fg} ${t[fg]} on ${bg} ${t[bg]}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(least);
    }
  });

  it("keeps the state colours apart for colour-blind eyes", () => {
    const states = ["needs", "info", "yours", "news", "waiting"];
    for (const [kind, matrix] of Object.entries(CVD)) {
      for (let i = 0; i < states.length; i++) {
        for (let j = i + 1; j < states.length; j++) {
          const [a, b] = [states[i]!, states[j]!];
          expect(t[a], `--look-paper-${a}`).toBeDefined();
          expect(t[b], `--look-paper-${b}`).toBeDefined();
          const apart = seenApart(t[a]!, t[b]!, matrix);
          expect(apart, `${a} / ${b} with ${kind}: ${apart.toFixed(1)}`).toBeGreaterThanOrEqual(4);
        }
      }
      // The two card heads meet each other in one list.
      const heads = seenApart(t["needs-soft"]!, t["info-soft"]!, matrix);
      expect(heads, `needs-soft / info-soft with ${kind}: ${heads.toFixed(1)}`).toBeGreaterThanOrEqual(4);
    }
  });

  it("keeps code readable on the sheet and on the tinted lines of a diff", async () => {
    expect(CHARTER_PAPER_COMMENT).toBe(t.low);
    const theme = await charterPaperTheme();
    const inks = new Set<string>();
    for (const rule of theme.tokenColors ?? []) {
      // A token with its own ground brings its own pair.
      if (rule.settings.foreground && !rule.settings.background) inks.add(rule.settings.foreground.slice(0, 7));
    }
    expect(inks.size).toBeGreaterThan(5);
    for (const ground of ["sheet", "needs-soft", "info-soft"]) {
      for (const ink of inks) {
        const ratio = contrast(ink, t[ground]!);
        expect(ratio, `code ${ink} on ${ground} ${t[ground]}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
