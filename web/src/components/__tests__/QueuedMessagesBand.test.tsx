// @vitest-environment jsdom
//
// Send queue band (docs/guides/send-queue.md): shown above the session while
// `aoe send` messages wait for the input box to be empty, gone when none do.

import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueuedMessagesBand } from "../QueuedMessagesBand";

afterEach(cleanup);

it("says how many messages wait for his draft and hides when none do", () => {
  const cases: [number | undefined, string | null][] = [
    [undefined, null],
    [0, null],
    [1, "1 message waiting for your input to be empty"],
    [3, "3 messages waiting for your input to be empty"],
  ];
  for (const [count, text] of cases) {
    const { unmount } = render(<QueuedMessagesBand count={count} />);
    const band = screen.queryByTestId("queued-messages-band");
    expect(band?.textContent ?? null, String(count)).toBe(text);
    unmount();
  }
  render(<QueuedMessagesBand count={2} inputMissing />);
  expect(screen.getByTestId("queued-messages-band").textContent).toBe(
    "2 messages wait. Terminal input not found for 2 minutes.",
  );
});
