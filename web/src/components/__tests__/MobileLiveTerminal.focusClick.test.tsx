// @vitest-environment jsdom
// A click that only brings the terminal into focus is not passed on: an agent that puts its text cursor where a
// click lands would otherwise take the next input in the middle of the text already in its box.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { alt, installResizeObserver, liveFrame, renderLiveTerminal } from "./liveTerminalHarness";

vi.mock("../../hooks/useWebSettings", () => ({
  useWebSettings: () => ({ settings: { mobileFontSize: 14, desktopFontSize: 14 }, update: vi.fn() }),
}));
installResizeObserver();

type Mock = ReturnType<typeof vi.fn>;
function term() {
  const view = renderLiveTerminal({ frame: liveFrame({ content: "a\nb\nc\n", ...alt }) });
  return { ...view, button: view.props.forwardButton as Mock };
}
const mouse = (over: Record<string, unknown> = {}) => ({
  pointerType: "mouse",
  button: 0,
  clientX: 10,
  clientY: 10,
  ...over,
});
function click(el: HTMLElement, over: Record<string, unknown> = {}) {
  fireEvent.pointerDown(el, mouse(over));
  fireEvent.pointerUp(el, mouse(over));
  fireEvent.click(el, mouse(over));
}
/** The reader was in another field, such as a For you reply. */
function elsewhere() {
  const other = document.createElement("textarea");
  other.dataset.elsewhere = "";
  document.body.append(other);
  other.focus();
}
afterEach(() => document.querySelectorAll("[data-elsewhere]").forEach((e) => e.remove()));

describe("a click that brings the terminal into focus", () => {
  it("focuses the terminal and sends the agent nothing", () => {
    const { scroller, button, input } = term();
    elsewhere();
    click(scroller);
    expect(document.activeElement).toBe(input());
    expect(button).not.toHaveBeenCalled();
  });

  it("is followed by clicks that do reach the agent", () => {
    const { scroller, button } = term();
    elsewhere();
    click(scroller);
    click(scroller);
    expect(button.mock.calls.map((c) => c.slice(0, 3))).toEqual([
      [0, false, false],
      [0, true, false],
    ]);
  });

  it("still selects text when it is dragged: press, motion and release arrive in order", () => {
    const { scroller, button } = term();
    elsewhere();
    fireEvent.pointerDown(scroller, mouse());
    expect(button).not.toHaveBeenCalled();
    fireEvent.pointerMove(scroller, mouse({ clientY: 60 }));
    fireEvent.pointerUp(scroller, mouse({ clientY: 60 }));
    const calls = button.mock.calls;
    expect(calls[0]!.slice(0, 3)).toEqual([0, false, false]);
    expect(calls[1]!.slice(0, 3)).toEqual([0, false, true]);
    expect(calls.at(-1)!.slice(0, 3)).toEqual([0, true, false]);
    // The press is reported where it was made, not where the drag was noticed.
    expect(calls[0]![5]).toBeLessThan(calls[1]![5]);
  });

  it("sends nothing when the browser cancels the press, and the next click reaches the agent", () => {
    const { scroller, button } = term();
    elsewhere();
    fireEvent.pointerDown(scroller, mouse());
    // A cancelled pointer reports no place of its own.
    fireEvent.pointerCancel(scroller, mouse({ clientX: 0, clientY: 60 }));
    expect(button).not.toHaveBeenCalled();
    click(scroller);
    expect(button).toHaveBeenCalledTimes(2);
  });

  it("counts a click that brings the browser window back as one, though the terminal kept its place in the page", () => {
    const { scroller, button, input } = term();
    input().focus();
    fireEvent.blur(window);
    fireEvent.focus(window);
    click(scroller);
    expect(button).not.toHaveBeenCalled();
    click(scroller);
    expect(button).toHaveBeenCalledTimes(2);
  });
});
