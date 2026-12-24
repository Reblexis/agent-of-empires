// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { DiffSettings } from "../DiffSettings";
import { LookSettings } from "../LookSettings";
import { PanelsSettings } from "../PanelsSettings";

function readStored(): Record<string, unknown> {
  const raw = window.localStorage.getItem("aoe-web-settings");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const boxes = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("input[type=checkbox]")) as HTMLInputElement[];

beforeEach(() => {
  window.localStorage.clear();
});

describe("DiffSettings localStorage contract", () => {
  it("side-by-side and tree toggles write diffViewLayout and diffViewMode", () => {
    const { container } = render(<DiffSettings />);
    const [splitBox, treeBox] = boxes(container);

    expect(splitBox!.checked).toBe(false); // defaults to unified
    fireEvent.click(splitBox!);
    expect(readStored().diffViewLayout).toBe("split");
    fireEvent.click(splitBox!);
    expect(readStored().diffViewLayout).toBe("unified");

    fireEvent.click(treeBox!);
    const mode = readStored().diffViewMode;
    expect(mode === "tree" || mode === "flat").toBe(true);
    fireEvent.click(treeBox!);
    expect(readStored().diffViewMode).toBe(mode === "tree" ? "flat" : "tree");
  });
});

describe("PanelsSettings localStorage contract", () => {
  it("panes default off, and each toggle writes its own key", () => {
    const { container } = render(<PanelsSettings />);
    const [diff, terminal, plugins] = boxes(container);
    expect(boxes(container)).toHaveLength(3);
    expect([diff!.checked, terminal!.checked, plugins!.checked]).toEqual([false, false, false]);

    fireEvent.click(diff!);
    expect(readStored().autoOpenDiffPane).toBe(true);
    expect(readStored().autoOpenTerminalPane).toBe(false);
    expect(readStored().autoOpenPluginPanes).toBe(false);

    fireEvent.click(terminal!);
    expect(readStored().autoOpenTerminalPane).toBe(true);

    fireEvent.click(plugins!);
    expect(readStored().autoOpenPluginPanes).toBe(true);

    fireEvent.click(diff!);
    expect(readStored().autoOpenDiffPane).toBe(false);
  });
});

describe("LookSettings localStorage contract", () => {
  it("defaults to today's look, and the ground picker shows only for Charter", () => {
    const { container } = render(<LookSettings />);
    const selects = () => Array.from(container.querySelectorAll("select")) as HTMLSelectElement[];
    expect(selects().map((s) => s.value)).toEqual(["today"]);

    fireEvent.change(selects()[0]!, { target: { value: "charter" } });
    expect(readStored().look).toBe("charter");
    expect(selects().map((s) => s.value)).toEqual(["charter", "day", "dark"]);

    fireEvent.change(selects()[1]!, { target: { value: "evening" } });
    expect(readStored().lookTone).toBe("evening");

    fireEvent.change(selects()[0]!, { target: { value: "today" } });
    expect(readStored().look).toBe("today");
    expect(selects()).toHaveLength(1);
  });
});
