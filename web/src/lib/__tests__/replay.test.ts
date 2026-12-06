import { expect, it } from "vitest";
import {
  clockSeconds,
  dayBounds,
  duration,
  eventsAround,
  shiftDay,
  visits,
  type ReplayDay,
  type ReplayEvent,
} from "../replay";

it("a local day is its midnight to the next, across daylight saving", () => {
  const cases: [string, string, string, string][] = [
    ["2026-12-05", "America/Los_Angeles", "2026-12-05T08:00:00.000Z", "2026-12-06T08:00:00.000Z"],
    ["2026-11-01", "America/Los_Angeles", "2026-11-01T07:00:00.000Z", "2026-11-02T08:00:00.000Z"],
    ["2026-12-05", "Europe/Prague", "2026-12-04T23:00:00.000Z", "2026-12-05T23:00:00.000Z"],
  ];
  for (const [day, tz, from, to] of cases) {
    const b = dayBounds(day, tz);
    expect([new Date(b.from).toISOString(), new Date(b.to).toISOString()], `${day} ${tz}`).toEqual([from, to]);
  }
  expect(shiftDay("2026-12-01", -1)).toBe("2026-11-30");
});

it("the feed shows his own actions or everything, around the playhead", () => {
  const m = 60_000;
  const ev = (min: number, kind: ReplayEvent["kind"], session = "a"): ReplayEvent => ({ at: min * m, kind, session });
  const events = [
    ev(0, "open"),
    ev(30, "open"),
    ev(31, "open"),
    ev(32, "sent"),
    ev(33, "reply"),
    ev(34, "from", "b"),
    ev(50, "sent"),
  ];
  expect(eventsAround(events, 40 * m, false).map((e) => e.at / m)).toEqual([30, 32]);
  expect(eventsAround(events, 40 * m, true).map((e) => e.kind)).toEqual(["open", "sent", "reply", "from"]);
  expect(duration(4380)).toBe("1h 13m");
});

it("the day reads as visits to the session in front, gaps named unknown or no input", () => {
  const m = 60_000;
  const day: ReplayDay = {
    from: 0,
    first: 0,
    sessions: {},
    events: [
      { at: 11 * m, kind: "sent", session: "a", text: "post it?" },
      { at: 12 * m, kind: "reply", session: "a", text: "Tuesday." },
      { at: 13 * m, kind: "from", session: "a", from: "c", text: "recap" },
      { at: 14 * m, kind: "from", session: "c", from: "a", text: "go" },
      { at: 15 * m, kind: "reply", session: "c", text: "done" },
      { at: 16 * m, kind: "sent", session: "b", text: "and b?" },
    ],
    touched: [{ session: "a", start: 10 * m, end: 14 * m }],
    front: [
      { session: "a", start: 10 * m, end: 20 * m },
      { session: "b", start: 40 * m, end: 50 * m },
    ],
    totals: [],
    unknown: [[20 * m, 35 * m]],
  };
  const v = visits(day, 60 * m);
  expect(v.map((x) => x.session ?? x.gap)).toEqual(["no input", "a", "unknown", "b", "no input"]);
  const a = v[1]!;
  expect(a.own).toBe(4 * m);
  expect(a.rows.map((r) => [r.kind, r.other])).toEqual([
    ["you", null],
    ["reply", null],
    ["in", "c"],
    ["out", "c"],
    ["you", "b"],
  ]);
  expect(a.elsewhere.map((r) => r.session)).toEqual(["c"]);
  expect(clockSeconds(day).get("a")).toBe(600);
});
