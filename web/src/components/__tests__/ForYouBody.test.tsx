// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ForYouBody } from "../ForYouBody";
import { ago, parseChart } from "../../lib/forYouChart";

afterEach(cleanup);

const BODY = [
  "Backtest finished.",
  "",
  "```chart",
  "# Return per strategy (%)",
  "Momentum: 22.7%",
  "Baseline: 17.1%",
  "```",
  "",
  "```diff",
  "@@ -1,2 +1,2 @@",
  "-old line",
  "+new line",
  "+another",
  "```",
  "",
  "- [x] parse",
  "- [x] draw",
  "- [ ] ship",
  "",
  "```chart",
  "no numbers here",
  "```",
].join("\n");

it("draws a session's charts, diffs and checklists in a For you body", () => {
  render(<ForYouBody text={BODY} />);

  const chart = screen.getByTestId("for-you-chart");
  expect(chart.textContent).toContain("Return per strategy (%)");
  // bars are to scale from zero; the largest leaves room for its label
  const widths = screen.getAllByTestId("for-you-bar").map((b) => parseFloat(b.style.width.slice(4)));
  expect(widths[0]).toBe(80);
  expect(widths[1]! / widths[0]!).toBeCloseTo(17.1 / 22.7, 5);

  expect(screen.getByTestId("for-you-diff").textContent).toContain("+2−1");
  expect(screen.getByRole("img", { name: "2 of 3 done" })).toBeTruthy();
  // a chart block without a number stays as code
  expect(screen.getAllByTestId("for-you-chart")).toHaveLength(1);
  expect(screen.getByText("no numbers here")).toBeTruthy();
});

it("reads chart rows and short times", () => {
  const rows = [
    ["Rust unit: 75s", { label: "Rust unit", value: 75, shown: "75s" }],
    ["Tests | 1,204 passed", { label: "Tests", value: 1204, shown: "1,204 passed" }],
    ["Delta = -3.5", { label: "Delta", value: -3.5, shown: "-3.5" }],
    ["just words", null],
  ] as const;
  for (const [line, row] of rows) {
    expect(parseChart(line)?.rows[0] ?? null, line).toEqual(row);
  }

  const now = Date.parse("2026-12-08T12:00:00Z");
  const times = [
    ["2026-12-08T11:59:30Z", "now"],
    ["2026-12-08T11:48:00Z", "12m ago"],
    ["2026-12-08T09:00:00Z", "3h ago"],
    ["bad", ""],
  ];
  for (const [iso, want] of times) expect(ago(iso!, now), iso).toBe(want);
});
