import { describe, expect, it } from "vitest";
import type { AnsiSegment } from "./ansi";
import { ECHO_CONFIRM_MS, EchoTracker, classifyInput, type EchoRow } from "./liveEcho";

// docs/guides/web/terminal.md, "Typing echoes locally".

const DIM = { dim: true };
const plainRow = (text: string, x: number, width = 20): EchoRow => ({
  segs: [{ text: text.padEnd(width, " "), style: {} }],
  x,
});
const shown = (t: EchoTracker, row: EchoRow) => {
  const r = t.render(row);
  return r && { text: r.segs.map((s) => s.text).join(""), x: r.x };
};
const PROMPT = "❯ ";

/** A tracker whose `❯` row has already echoed this browser's typing. */
function trustedTracker() {
  const t = new EchoTracker();
  t.input("h", plainRow(PROMPT, 2), 0);
  t.reconcile(plainRow(`${PROMPT}h`, 3));
  return t;
}

describe("classifyInput", () => {
  it("predicts plain single-cell characters and Backspace, nothing else", () => {
    const cases: [string, string | null][] = [
      ["a", "a"],
      ["hi there", "hi there"],
      ["\x7f", "<bs>"],
      ["ab\x7f", "ab<bs>"],
      ["é", "é"],
      ["\r", null], // Enter
      ["\t", null],
      ["\x1b", null],
      ["\x1b[A", null], // arrow
      ["\x03", null], // Ctrl+C
      ["\x1b\x7f", null], // Alt+Backspace
      ["\x1b[200~paste\x1b[201~", null],
      ["中", null], // wide
      ["", null],
    ];
    for (const [input, expected] of cases) {
      const evs = classifyInput(input);
      const got = evs && evs.map((e) => (e.kind === "bs" ? "<bs>" : e.ch)).join("");
      expect(got, JSON.stringify(input)).toBe(expected);
    }
  });
});

describe("EchoTracker", () => {
  it("a password prompt never shows what is typed", () => {
    const t = new EchoTracker();
    const row = plainRow("[sudo] password for v: ", 23, 40);
    t.input("s3cret", row, 0);
    expect(shown(t, row)).toBeNull();
    // The server never echoes; the cursor stays put.
    t.reconcile(row);
    expect(shown(t, row)).toBeNull();
  });

  it("the first character on an unproven row waits for the echo, the rest are instant", () => {
    const t = new EchoTracker();
    t.input("h", plainRow(PROMPT, 2), 0);
    expect(shown(t, plainRow(PROMPT, 2))).toBeNull();
    t.reconcile(plainRow(`${PROMPT}h`, 3));
    t.input("i", plainRow(`${PROMPT}h`, 3), 160);
    expect(shown(t, plainRow(`${PROMPT}h`, 3))).toEqual({
      text: `${PROMPT}hi`.padEnd(20),
      x: 4,
    });
  });

  it("typing on a trusted row shows at once, and the confirming frame gives way to the real screen", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}h`, 3);
    t.input("ello", row, 20);
    expect(shown(t, row)).toEqual({ text: `${PROMPT}hello`.padEnd(20), x: 7 });
    // The server has processed two of the four so far.
    const partial = plainRow(`${PROMPT}hel`, 5);
    t.reconcile(partial);
    // Progress restarts the confirmation clock.
    expect(t.deadline()).toBeNull();
    t.arm(170);
    expect(t.deadline()).toBe(170 + ECHO_CONFIRM_MS);
    expect(shown(t, partial)).toEqual({
      text: `${PROMPT}hello`.padEnd(20),
      x: 7,
    });
    const done = plainRow(`${PROMPT}hello`, 7);
    t.reconcile(done);
    expect(shown(t, done)).toBeNull();
  });

  it("Backspace removes at once, including characters the server already drew", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}hey`, 5);
    t.input("\x7f\x7f", row, 20);
    expect(shown(t, row)).toEqual({ text: `${PROMPT}h`.padEnd(20), x: 3 });
  });

  it("dim placeholder text right of the cursor is cleared, other text moves along", () => {
    const t = trustedTracker();
    const placeholder: EchoRow = {
      segs: [
        { text: PROMPT, style: {} },
        { text: "Try", style: DIM },
        { text: " ", style: {} },
        { text: '"refactor"', style: DIM },
      ],
      x: 2,
    };
    t.input("a", placeholder, 20);
    expect(shown(t, placeholder)).toEqual({
      text: `${PROMPT}a`.padEnd(16),
      x: 3,
    });

    const midLine = plainRow(`${PROMPT}hllo`, 3);
    const t2 = trustedTracker();
    t2.input("e", midLine, 30);
    expect(shown(t2, midLine)).toEqual({
      text: `${PROMPT}hello`.padEnd(20),
      x: 4,
    });
  });

  it("keeps the inserted character in the style of the text before it", () => {
    const t = trustedTracker();
    const red = { fg: "red" };
    const row: EchoRow = {
      segs: [{ text: `${PROMPT}ab`, style: red } as AnsiSegment, { text: "   ", style: {} }],
      x: 4,
    };
    t.input("c", row, 20);
    const r = t.render(row)!;
    expect(r.segs[0]).toEqual({ text: `${PROMPT}abc`, style: red });
  });

  it("a contradicting frame drops every prediction at once", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}h`, 3);
    t.input("i", row, 20);
    // The app autocompleted instead of echoing.
    const other = plainRow(`${PROMPT}help`, 6);
    t.reconcile(other);
    expect(shown(t, other)).toBeNull();
    expect(t.pending()).toBe(false);
  });

  it("an unconfirmed prediction expires and its row has to earn trust again", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}h`, 3);
    t.input("i", row, 20);
    expect(t.deadline()).toBe(20 + ECHO_CONFIRM_MS);
    t.expire(20 + ECHO_CONFIRM_MS);
    expect(shown(t, row)).toBeNull();
    t.input("j", row, 2000);
    expect(shown(t, row)).toBeNull();
  });

  it("an unpredictable key drops pending predictions", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}h`, 3);
    t.input("i", row, 20);
    t.input("\r", row, 30);
    expect(shown(t, row)).toBeNull();
    expect(t.pending()).toBe(false);
  });

  it("never predicts past the end of the row", () => {
    const t = trustedTracker();
    const row = plainRow(`${PROMPT}h`, 3, 5);
    t.input("a", row, 20);
    expect(shown(t, row)).toEqual({ text: `${PROMPT}ha `, x: 4 });
    // One more would put the cursor past the last cell (the app may wrap).
    t.input("b", row, 30);
    expect(shown(t, row)).toBeNull();
    expect(t.pending()).toBe(false);
  });

  it("without a cursor row there is nothing to predict on", () => {
    const t = trustedTracker();
    t.input("a", null, 20);
    expect(t.pending()).toBe(false);
  });

  // The screen does not keep trailing spaces: right after a space, or on an
  // empty prompt, the cursor sits past the row's last visible character.
  // These rows crashed the dashboard ("Something went wrong") and, on a
  // keystroke, stopped typing from reaching the session (2026-10-10).
  const trimmedRow = (text: string, x: number, width = 20): EchoRow => ({
    segs: text ? [{ text, style: {} }] : [],
    x,
    width,
  });

  it("typing after a space no longer crashes the view or stops typing", () => {
    const t = trustedTracker();
    const row = trimmedRow(`${PROMPT}hello`, 8);
    expect(() => t.input("w", row, 20)).not.toThrow();
    expect(shown(t, row)).toEqual({
      text: `${PROMPT}hello w`.padEnd(20),
      x: 9,
    });
    const echoed = trimmedRow(`${PROMPT}hello w`, 9);
    expect(() => t.reconcile(echoed)).not.toThrow();
    expect(t.pending()).toBe(false);
  });

  it("Backspace past the row's last visible character removes the trailing space", () => {
    const t = trustedTracker();
    const row = trimmedRow(`${PROMPT}hello`, 8);
    expect(() => t.input("\x7f", row, 20)).not.toThrow();
    expect(shown(t, row)).toEqual({ text: `${PROMPT}hello`.padEnd(20), x: 7 });
  });

  it("an empty prompt whose trailing space is trimmed predicts like a padded one", () => {
    const t = new EchoTracker();
    const shell = "v@box:~$ ";
    expect(() => t.input("l", trimmedRow(shell.trimEnd(), 9), 0)).not.toThrow();
    expect(() => t.reconcile(trimmedRow(`${shell}l`, 10))).not.toThrow();
    const row = trimmedRow(`${shell}l`, 10);
    t.input("s", row, 20);
    expect(shown(t, row)).toEqual({ text: `${shell}ls`.padEnd(20), x: 11 });
  });

  it("a snapshot whose cursor is past the row's text settles without crashing", () => {
    const t = trustedTracker();
    t.input("ab", plainRow(`${PROMPT}h`, 3), 20);
    // The app drew a space and moved on: cursor past the visible text.
    expect(() => t.reconcile(trimmedRow(`${PROMPT}h`, 6))).not.toThrow();
    expect(() => t.render(trimmedRow(`${PROMPT}h`, 6))).not.toThrow();
  });

  it("an empty row and a row with no known width never throw", () => {
    for (const row of [
      trimmedRow("", 0),
      trimmedRow("", 5),
      { segs: [], x: 4 },
      { segs: [{ text: "ab", style: {} }], x: 7 },
    ]) {
      const t = trustedTracker();
      expect(() => t.input("x\x7f\x7fy", row, 20)).not.toThrow();
      expect(() => t.render(row)).not.toThrow();
      expect(() => t.reconcile(row)).not.toThrow();
    }
  });

  it("prediction never throws, whatever rows and keys arrive", () => {
    // Deterministic pseudo-random rows, cursors and keys.
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const alphabet = ["a", " ", "❯", "\x7f", "中", "é"];
    const randomRow = (): EchoRow => {
      const len = rnd(12);
      let text = "";
      for (let i = 0; i < len; i++) text += alphabet[rnd(alphabet.length - 1)];
      const segs = rnd(4) === 0 ? [] : [{ text, style: rnd(3) === 0 ? DIM : {} }];
      return { segs, x: rnd(16), ...(rnd(2) ? { width: 1 + rnd(16) } : {}) };
    };
    const t = new EchoTracker();
    for (let i = 0; i < 5000; i++) {
      const row = rnd(5) === 0 ? null : randomRow();
      const op = rnd(3);
      expect(() => {
        if (op === 0) t.input(alphabet[rnd(alphabet.length)]!, row, i);
        else if (op === 1) t.reconcile(row);
        else if (row) t.render(row);
      }).not.toThrow();
    }
  });

  // Viktor, 27 Nov 2026: "terminal seems like it's still laggy and often delayed ... make sure it's always
  // immediate only thing that's then loading is the sending itself". Measured: every character after a prompt's
  // first line waited for the server.
  describe("typing is immediate on every line of a prompt", () => {
    const W = 30;
    const text = (segs: AnsiSegment[] | null | undefined) => (segs ? segs.map((s) => s.text).join("") : null);
    /** A row of Claude's input box (2 columns kept free at the right edge) with the rule line under it. */
    const boxRow = (row: string, x: number, below = "─".repeat(W)): EchoRow => ({
      segs: [{ text: row, style: {} }],
      x,
      width: W,
      below: [{ text: below, style: {} }],
      wrapMargin: 2,
    });
    const agentTracker = () => {
      const t = new EchoTracker();
      t.setTrustAll(true);
      return t;
    };

    it("an agent's input box shows the first character at once", () => {
      const t = agentTracker();
      const row = boxRow("❯ ", 2);
      t.input("h", row, 0);
      expect(text(t.render(row)?.segs)).toBe("❯ h".padEnd(W));
    });

    it("the second line of a prompt shows typing at once, without an echo of its own", () => {
      const t = trustedTracker();
      // The prompt wrapped: the cursor's row is now a continuation row the server has never echoed on.
      const row = plainRow("  second line", 13);
      t.input("s", row, 200);
      expect(shown(t, row)).toEqual({ text: "  second lines".padEnd(20), x: 14 });
    });

    it("a password prompt after Enter still never shows what is typed", () => {
      const t = trustedTracker();
      t.input("sudo ls", plainRow(`${PROMPT}h`, 3), 10);
      t.input("\r", plainRow(`${PROMPT}h`, 3), 20);
      const row = plainRow("[sudo] password for v: ", 23, 40);
      t.input("s3cret", row, 30);
      expect(shown(t, row)).toBeNull();
    });

    it("the word that no longer fits moves to the next row as it is typed", () => {
      const t = agentTracker();
      // 26 text columns (30 wide, 2 of prompt, 2 kept free); the row is full with the cursor resting at column 28.
      const full = "❯ " + "a".repeat(20) + " bbbbb";
      const row = boxRow(full, 28);
      t.input("c", row, 0);
      const r = t.render(row)!;
      expect(text(r.segs)).toBe(("❯ " + "a".repeat(20)).padEnd(W));
      expect(text(r.below)).toBe("  bbbbbc".padEnd(W));
      expect(r.x).toBe(8);
      // More typing continues on the new row, and the server's frame of that row confirms all of it.
      t.input("d", row, 10);
      expect(text(t.render(row)!.below)).toBe("  bbbbbcd".padEnd(W));
      const wrapped = boxRow("  bbbbbcd", 9);
      t.reconcile(wrapped);
      expect(t.pending()).toBe(false);
    });

    it("a row that is one long word breaks where it is full", () => {
      const t = agentTracker();
      const row = boxRow("❯ " + "a".repeat(26), 28);
      t.input("b", row, 0);
      const r = t.render(row)!;
      expect(text(r.segs)).toBe(("❯ " + "a".repeat(26)).padEnd(W));
      expect(text(r.below)).toBe("  b".padEnd(W));
      expect(r.x).toBe(3);
    });

    it("a space typed at a full row puts the cursor at the start of the next row", () => {
      const t = agentTracker();
      const row = boxRow("❯ " + "a".repeat(26), 28);
      t.input(" c", row, 0);
      const r = t.render(row)!;
      expect(text(r.below)).toBe("  c".padEnd(W));
      expect(r.x).toBe(3);
    });

    it("the last column of the box fills without wrapping", () => {
      const t = agentTracker();
      const row = boxRow("❯ " + "a".repeat(25), 27);
      t.input("b", row, 0);
      const r = t.render(row)!;
      expect(text(r.segs)).toBe(("❯ " + "a".repeat(25) + "b").padEnd(W));
      expect(r.below).toBeNull();
      expect(r.x).toBe(28);
    });

    it("a wrap the agent draws differently gives way to its screen", () => {
      const t = agentTracker();
      const row = boxRow("❯ " + "a".repeat(20) + " bbbbb", 28);
      t.input("c", row, 0);
      // The agent kept the word on the first row after all.
      const other = boxRow("  c", 3);
      t.reconcile(other);
      expect(t.pending()).toBe(false);
      expect(t.render(other)).toBeNull();
    });

    it("Backspace at the start of a continuation row waits for the server", () => {
      const t = agentTracker();
      const row = boxRow("  ", 2);
      t.input("\x7f", row, 0);
      expect(t.render(row)).toBeNull();
    });

    // Viktor, 27 Nov 2026: "typing in there and scrolling atc.. sould be [immediate].. i thinkk there may be lags
    // or buffering issues". In Codex every letter from the second line on waited a round trip: one dropped
    // prediction left each later key predicted on a screen that did not hold the keys still on their way.
    describe("a dropped prediction never makes typing fall behind", () => {
      const row = (t: string, x: number, ack: number): EchoRow => ({ ...boxRow(t, x), ack });

      it("keys still on their way are predicted on top of the frame that contradicted the prediction", () => {
        const t = agentTracker();
        t.input("a", row("› ", 2, 0), 0, 1);
        t.input("b", row("› ", 2, 0), 10, 2);
        t.input("c", row("› ", 2, 0), 20, 3);
        // The app drew the first key its own way (on the next row); keys 2 and 3 had not reached it yet.
        const moved = row("  x", 3, 1);
        t.reconcile(moved);
        expect(text(t.render(moved)?.segs)).toBe("  xbc".padEnd(W));
      });

      it("a key pressed after a drop shows with the keys before it that the frame does not hold yet", () => {
        const t = agentTracker();
        t.input("a", row("› ", 2, 0), 0, 1);
        const moved = row("  x", 3, 0);
        // A frame drawn before key 1 arrived, showing something the prediction did not expect.
        t.reconcile(moved);
        t.input("b", moved, 10, 2);
        expect(text(t.render(moved)?.segs)).toBe("  xab".padEnd(W));
      });

      it("typing fast through a line the agent wraps its own way keeps every later letter instant", () => {
        const t = agentTracker();
        let seq = 0;
        // The server is two keys behind the browser throughout.
        let screen = row("  qq", 4, 0);
        t.reconcile(screen);
        t.input("q", screen, 0, ++seq);
        t.input("q", screen, 0, ++seq);
        // An unexpected redraw (not what was predicted) arrives, holding key 1 only.
        screen = row("  QQq", 5, 1);
        t.reconcile(screen);
        for (let i = 0; i < 6; i++) {
          t.input("q", screen, 0, ++seq);
          const r = t.render(screen);
          expect(r, `key ${seq}`).not.toBeNull();
          expect(text(r!.segs)!.trimEnd().length, `key ${seq}`).toBe(5 + (seq - 1));
          // The frame holding the key before the last one arrives.
          screen = row("  QQq" + "q".repeat(seq - 2), 5 + seq - 2, seq - 1);
          t.reconcile(screen);
          expect(text(t.render(screen)?.segs)!.trimEnd().length).toBe(5 + (seq - 1));
        }
      });

      it("a key that is not plain typing, still on its way, makes the view wait for the server", () => {
        const t = agentTracker();
        t.input("a", row("› ", 2, 0), 0, 1);
        t.input("\r", row("› ", 2, 0), 10, 2);
        const next = row("› ", 2, 1);
        t.input("b", next, 20, 3);
        expect(t.render(next)).toBeNull();
        // Once the server has received Enter, typing is predicted again.
        const after = row("› ", 2, 2);
        t.reconcile(after);
        expect(text(t.render(after)?.segs)).toBe("› b".padEnd(W));
      });

      it("a key sent around the tracker (a toolbar key, a wheel step) counts as not plain typing", () => {
        const t = agentTracker();
        t.input("a", row("› ", 2, 0), 0, 1);
        // Key 2 went out another way; key 3 is typed while both are on their way.
        const next = row("› a", 3, 1);
        t.reconcile(next);
        t.input("b", next, 20, 3);
        expect(t.render(next)).toBeNull();
        const after = row("› a", 3, 2);
        t.reconcile(after);
        expect(text(t.render(after)?.segs)).toBe("› ab".padEnd(W));
      });

      it("a password prompt still never shows what is typed, whatever the frames say", () => {
        const t = new EchoTracker();
        const pw = (ack: number): EchoRow => ({
          segs: [{ text: "[sudo] password for v: ", style: {} }],
          x: 23,
          width: 40,
          ack,
        });
        t.input("s", pw(0), 0, 1);
        t.input("3", pw(0), 10, 2);
        t.reconcile(pw(1));
        t.input("c", pw(1), 20, 3);
        expect(t.render(pw(1))).toBeNull();
        t.reconcile(pw(3));
        expect(t.render(pw(3))).toBeNull();
      });
    });

    it("a shell prompt does not predict a wrap", () => {
      const t = trustedTracker();
      const row = plainRow(`${PROMPT}${"a".repeat(17)}`, 19);
      t.input("b", row, 0);
      expect(shown(t, row)).toBeNull();
    });
  });
});
