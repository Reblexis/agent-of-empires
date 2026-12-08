import { describe, expect, it } from "vitest";
import type { LiveFrame } from "../hooks/useLiveTerminal";
import { HISTORY_CAP_LINES, mergeFrame } from "./liveHistory";
import { LineParseCache, lineText } from "./liveTermLines";

// docs/guides/web/terminal.md, "Scrollback is local".

// Builds a frame the way the hook holds it: the last `historyInFrame` history lines, then the screen.
function frameOf(
  all: string[],
  screen: string[],
  history: number,
  historyInFrame: number,
  extra: Partial<LiveFrame> = {},
): LiveFrame {
  const lines = [...all.slice(history - historyInFrame, history), ...screen];
  return {
    content: lines.map((l) => `${l}\n`).join(""),
    lines,
    rows: screen.length,
    history,
    cursor: null,
    altScreen: false,
    mouse: false,
    mouseSgr: false,
    ...extra,
  };
}

const lines = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `line ${from + i}`);
const screen = ["$ prompt", "", "status"];

// eslint-disable-next-line no-control-regex
const plain = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, "");
const rendered = (frame: LiveFrame) => new LineParseCache().lines(frame.lines!).map(lineText);

describe("mergeFrame", () => {
  it("a frame carrying the whole history becomes a complete copy", () => {
    const all = lines(100);
    const r = mergeFrame(null, frameOf(all, screen, 100, 100));
    expect(r.complete).toBe(true);
    expect(r.cache?.lines.length).toBe(100);
    expect(rendered(r.frame)).toEqual([...all, ...screen]);
  });

  it("a small live frame after a complete copy still renders the whole history, with no spacer", () => {
    const all = lines(110);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    // The agent appended 10 lines; the live frame only carries 30 history lines.
    const r = mergeFrame(first.cache, frameOf(all, screen, 110, 30));
    expect(r.complete).toBe(true);
    expect(r.cache?.history).toBe(110);
    expect(rendered(r.frame)).toEqual([...all, ...screen]);
    // The component's spacer is history minus the frame's history lines.
    expect(r.frame.lines!.length - r.frame.rows).toBe(r.frame.history);
  });

  it("the screen rows are the frame's own, so the cursor row and local echo see the live screen", () => {
    const all = lines(100);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    const r = mergeFrame(first.cache, frameOf(all, ["$ typed", "", "status"], 100, 10));
    expect(r.frame.lines!.slice(-3)).toEqual(["$ typed", "", "status"]);
  });

  it("a partial copy that grows by appends stays incomplete", () => {
    const all = lines(500);
    const first = mergeFrame(null, frameOf(all, screen, 490, 30));
    expect(first.complete).toBe(false);
    const r = mergeFrame(first.cache, frameOf(all, screen, 500, 30));
    expect(r.complete).toBe(false);
    expect(r.cache?.lines.map(plain)).toEqual(all.slice(460, 500));
  });

  it("aligns when tmux's history is full and the oldest lines scroll away (count unchanged)", () => {
    const before = lines(2000);
    const first = mergeFrame(null, frameOf(before, screen, 2000, 2000));
    const after = lines(2000, 5); // 5 new lines appended, 5 oldest trimmed
    const r = mergeFrame(first.cache, frameOf(after, screen, 2000, 30));
    expect(r.complete).toBe(true);
    expect(rendered(r.frame)).toEqual([...after, ...screen]);
  });

  it("a history that no longer matches (cleared, rewritten) is dropped and must be downloaded again", () => {
    const all = lines(100);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    const other = lines(100, 1000);
    const r = mergeFrame(first.cache, frameOf(other, screen, 100, 30));
    expect(r.complete).toBe(false);
    // Nothing stale is shown: only what this frame itself carries.
    expect(rendered(r.frame)).toEqual([...other.slice(70), ...screen]);
  });

  it("more output between two frames than a frame covers is a gap, not a guess", () => {
    const all = lines(200);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    const r = mergeFrame(first.cache, frameOf(all, screen, 200, 30));
    expect(r.complete).toBe(false);
    expect(rendered(r.frame)).toEqual([...all.slice(170), ...screen]);
  });

  it("a long reply printed at once shows from its first line, though a repeated line matches by chance", () => {
    // Viktor, 5 Dec 2026, on a reply whose opening lines were missing: "why dont i see any explanation for this
    // question". A reply longer than a frame's history lines lands between two frames; its 11th line repeats the
    // last line already copied (a tool line such as "Applied autostash."), which used to "prove" a 1-line overlap and
    // splice the frame on top, dropping the reply's first 10 lines.
    const tool = "  ⎿  Applied autostash.";
    const reply = Array.from({ length: 40 }, (_, i) => (i === 10 ? tool : `reply line ${i}`));
    const cases = [
      { name: "history still growing", before: [...lines(499), tool], full: false },
      { name: "history full, count unchanged", before: [...lines(1999), tool], full: true },
    ];
    for (const { name, before, full } of cases) {
      const first = mergeFrame(null, frameOf(before, screen, before.length, before.length));
      const after = full ? [...before, ...reply].slice(reply.length) : [...before, ...reply];
      const r = mergeFrame(first.cache, frameOf(after, screen, after.length, 30));
      const shown = rendered(r.frame).slice(0, -screen.length);
      // Either the copy is right, or it says it is not and gets downloaded again; never a silent gap.
      if (r.complete) expect(shown, name).toEqual(after);
      else expect(shown, name).toEqual(after.slice(-30));
    }
  });

  it("a message arriving while you read never leaves an empty top above it", () => {
    // Viktor, 7 Dec 2026: "why does this session keep having empty top ? iam losing the conversiaotn..". The download
    // reads tmux's history (trimmed to 1959 lines), the live stream counts its own grid's (2000): the counts never
    // agree, so each frame used to drop the copy and show ~1960 blank rows above the newest message.
    const all = lines(3000);
    const message = ["❯ #2416 path view is at the top", "  of the doc."];
    const cases = [
      { name: "stream counts more history than tmux kept", downloaded: 1959, live: 2000 },
      { name: "tmux dropped its oldest tenth between frames", downloaded: 2000, live: 1800 },
    ];
    for (const { name, downloaded, live } of cases) {
      const first = mergeFrame(null, frameOf(all.slice(-downloaded), screen, downloaded, downloaded));
      let cache = first.cache;
      let content = all;
      // Two frames in a row, so a copy that only survives one does not pass.
      for (const arrived of [message, lines(5, 9000)]) {
        content = [...content, ...arrived];
        const r = mergeFrame(cache, frameOf(content.slice(-live), screen, live, 30));
        cache = r.cache;
        const shown = rendered(r.frame).slice(0, -screen.length);
        expect(r.complete, name).toBe(true);
        const kept = Math.min(downloaded, live);
        expect(shown.slice(-kept), name).toEqual(content.slice(-kept));
        // Blank rows above the copy (the component's spacer) only for lines the download never had.
        expect(r.frame.history - shown.length, name).toBeLessThanOrEqual(Math.max(0, live - downloaded));
      }
    }
  });

  it("style from an older capture never bleeds into lines spliced after it", () => {
    // tmux emits SGR only on change, so a cached line can leave bold on;
    // the next capture's first line starts from the default style.
    const all = [...lines(10), "\x1b[1mbold", "plain mid", "plain after"];
    const first = mergeFrame(null, frameOf(all, screen, 12, 12));
    const r = mergeFrame(first.cache, frameOf(all, screen, 13, 2));
    const parsed = new LineParseCache().lines(r.frame.lines!);
    expect(parsed.map(lineText).slice(10, 13)).toEqual(["bold", "plain mid", "plain after"]);
    expect(parsed[10]![0]!.style.bold).toBe(true);
    expect(parsed[11]![0]!.style.bold).toBeFalsy();
  });

  it("alt-screen frames pass through and keep the copy for when the app exits", () => {
    const all = lines(100);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    const alt = frameOf([], ["vim"], 0, 0, { altScreen: true, mouse: true });
    const r = mergeFrame(first.cache, alt);
    expect(r.frame).toBe(alt);
    expect(r.cache).toBe(first.cache);
    expect(r.complete).toBe(true);
  });

  it("keeps at most the cap of history lines", () => {
    const all = lines(HISTORY_CAP_LINES + 50);
    const first = mergeFrame(null, frameOf(all, screen, HISTORY_CAP_LINES, HISTORY_CAP_LINES - screen.length));
    expect(first.complete).toBe(true);
    const r = mergeFrame(first.cache, frameOf(all, screen, HISTORY_CAP_LINES + 50, 60));
    expect(r.cache!.lines.length).toBe(HISTORY_CAP_LINES);
    expect(rendered(r.frame).slice(-screen.length - 1)).toEqual([all.at(-1), ...screen]);
  });

  it("a frame with no history lines keeps an unchanged copy and drops a changed one", () => {
    const all = lines(100);
    const first = mergeFrame(null, frameOf(all, screen, 100, 100));
    const same = mergeFrame(first.cache, frameOf(all, screen, 100, 0));
    expect(same.complete).toBe(true);
    expect(rendered(same.frame)).toEqual([...all, ...screen]);
    const grew = mergeFrame(first.cache, frameOf(lines(101), screen, 101, 0));
    expect(grew.complete).toBe(false);
  });

  it("an empty history is complete from the first frame", () => {
    const r = mergeFrame(null, frameOf([], screen, 0, 0));
    expect(r.complete).toBe(true);
    expect(rendered(r.frame)).toEqual(screen);
  });

  it("a frame without lines is split from its content", () => {
    const all = lines(20);
    const { lines: _drop, ...noLines } = frameOf(all, screen, 20, 20);
    const r = mergeFrame(null, noLines);
    expect(r.complete).toBe(true);
    expect(rendered(r.frame)).toEqual([...all, ...screen]);
  });
});
