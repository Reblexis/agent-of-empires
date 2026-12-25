// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyLook,
  currentLook,
  LOOK_CHANGED_EVENT,
  lookSyntax,
  lightTerminalApplies,
  normalizeLook,
  normalizeLookTonePref,
  resolveLookTone,
} from "./look";

const at = (hour: number) => new Date(2026, 11, 24, hour, 30);

afterEach(() => {
  delete document.documentElement.dataset.look;
  delete document.documentElement.dataset.lookTone;
});

describe("look", () => {
  it("falls back to today's look for anything unknown", () => {
    for (const [input, expected] of [
      ["charter", "charter"],
      ["today", "today"],
      ["kingsblade", "today"],
      [undefined, "today"],
    ] as const) {
      expect(normalizeLook(input), String(input)).toBe(expected);
    }
  });

  it("the ground is paper unless a tone was chosen", () => {
    for (const [input, expected] of [
      [undefined, "day"],
      ["dusk", "day"],
      ["auto", "auto"],
      ["evening", "evening"],
    ] as const) {
      expect(normalizeLookTonePref(input), String(input)).toBe(expected);
    }
  });

  it("auto tone is evening from 19:00 to 07:00, and a fixed tone ignores the clock", () => {
    for (const [pref, hour, expected] of [
      ["auto", 6, "evening"],
      ["auto", 7, "day"],
      ["auto", 18, "day"],
      ["auto", 19, "evening"],
      ["day", 23, "day"],
      ["evening", 12, "evening"],
    ] as const) {
      expect(resolveLookTone(pref, at(hour)), `${pref} at ${hour}`).toBe(expected);
    }
  });

  it("marks <html> for charter, clears it for today, and announces only real changes", () => {
    const heard = vi.fn();
    window.addEventListener(LOOK_CHANGED_EVENT, heard);
    applyLook("charter", "auto", "dark", at(10));
    expect(currentLook()).toEqual({ look: "charter", tone: "day" });
    expect(document.documentElement.style.colorScheme).toBe("light");
    applyLook("charter", "auto", "dark", at(11));
    expect(heard).toHaveBeenCalledTimes(1);
    applyLook("charter", "auto", "dark", at(21));
    expect(currentLook()).toEqual({ look: "charter", tone: "evening" });
    applyLook("today", "auto", "dark", at(21));
    expect(document.documentElement.dataset.look).toBeUndefined();
    expect(document.documentElement.dataset.lookTone).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(3);
    window.removeEventListener(LOOK_CHANGED_EVENT, heard);
  });

  it("the paper terminal needs the paper ground and a browser that can re-value colours", () => {
    const supports = vi.fn(() => true);
    vi.stubGlobal("CSS", { supports });
    const cases = [
      ["light", "day", true, true],
      ["light", "evening", true, false],
      ["dark", "day", true, false],
      // Without relative colours an agent's dark-ground colours would land on paper unchanged.
      ["light", "day", false, false],
    ] as const;
    for (const [term, tone, canRevalue, expected] of cases) {
      supports.mockReturnValue(canRevalue);
      expect(lightTerminalApplies(term, tone), `${term}/${tone}/${canRevalue}`).toBe(expected);
    }
    supports.mockReturnValue(true);
    applyLook("charter", "day", "light", at(21));
    expect(document.documentElement.dataset.lookTerm).toBe("light");
    applyLook("today", "day", "light", at(21));
    expect(document.documentElement.dataset.lookTerm).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("charter by day reads code on a light ground; today's look keeps the theme's syntax", () => {
    expect(lookSyntax("charter", "day")).toEqual({ theme: "charter-paper", appearance: "light" });
    expect(lookSyntax("charter", "evening")?.appearance).toBe("dark");
    expect(lookSyntax("today", "day")).toBeNull();
  });
});
