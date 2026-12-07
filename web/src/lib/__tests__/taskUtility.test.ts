import { describe, expect, it } from "vitest";
import {
  currentEstimate,
  finishSteps,
  termMarket,
  utilityTotal,
  type TaskUtility,
  type UtilitySnapshot,
} from "../taskUtility";

// Task #2330 as the design showed it (6 Dec 2026), from the live My Utility books.
const u: TaskUtility = {
  terms: [
    {
      instance: "https://telarchy.fleet.vcihal.com",
      workspace: "ef0b39e6-dedb-4636-942c-cd7ea8de75df",
      metric: "Fears",
      date: "2027-01-01",
      weight: 90,
      inverse: true,
    },
    {
      instance: "https://telarchy.fleet.vcihal.com",
      workspace: "ef0b39e6-dedb-4636-942c-cd7ea8de75df",
      metric: "Social influence",
      date: "2027-03-01",
      weight: 30,
    },
    {
      instance: "https://telarchy.fleet.vcihal.com",
      workspace: "ef0b39e6-dedb-4636-942c-cd7ea8de75df",
      metric: "Reputation",
      date: "2027-02-01",
      weight: 22.5,
    },
  ],
  divisor: 800,
};

describe("task utility", () => {
  // Viktor, 6 Dec 2026: "item in a tutilty formula is metric+date ... because eac metric has differnt dates".
  it("names each term's market with its own date and a workspace only outside My Utility", () => {
    const cases: [Parameters<typeof termMarket>[0], string][] = [
      [u.terms[0]!, "Fears[2027-01-01]"],
      [
        {
          instance: "https://telarchy.com",
          workspace: "feedglade-3",
          metric: "Activated accounts, last 30 days",
          date: "2027-01-01",
          weight: null,
        },
        "feedglade-3:Activated accounts, last 30 days[2027-01-01]",
      ],
    ];
    for (const [term, want] of cases) expect(termMarket(term)).toBe(want);
  });

  it("totals stop and finish, and gives none while a weight is unset", () => {
    expect(utilityTotal(u, [600, 160, 255])).toBeCloseTo(58.17, 2);
    expect(utilityTotal(u, [592, 163, 257])).toBeCloseTo(59.24, 2);
    expect(utilityTotal(u, [600, 160])).toBeNull();
    expect(utilityTotal({ ...u, terms: [{ ...u.terms[0]!, weight: null }] }, [600])).toBeNull();
  });

  it("shows an estimate only for the terms it answered, and steps the finish line at each term's date", () => {
    const estimate = { at: "", session: null, terms: ["a", "b"], stop: [600, 160, 255], finish: [592, 163, 257] };
    const snap = (terms: string[]): UtilitySnapshot => ({
      utility: u,
      terms,
      estimate,
      asked: null,
      next_at: null,
      can_refresh: true,
    });
    expect(currentEstimate(snap(["a", "b"]))).toBe(estimate);
    expect(currentEstimate(snap(["a", "c"]))).toBeNull();
    const steps = finishSteps(u, estimate)!;
    expect(steps.map((s) => s.date)).toEqual(["2027-01-01", "2027-02-01", "2027-03-01"]);
    expect(steps[2]!.value).toBeCloseTo(59.24, 2);
  });
});
