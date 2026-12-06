import { expect, it } from "vitest";
import { dayBounds, duration, eventsAround, shiftDay, type ReplayEvent } from "../replay";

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
