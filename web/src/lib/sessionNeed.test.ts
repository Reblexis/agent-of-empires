import { describe, expect, it } from "vitest";

import { sessionNeed, workspaceNeed } from "./sessionNeed";
import type { SessionResponse, Workspace } from "./types";

const s = (over: Partial<SessionResponse>) => ({ status: "Idle", priority: 0, ...over }) as SessionResponse;

describe("the need tag", () => {
  it("names where each session stands", () => {
    const cases: [Partial<SessionResponse>, string | null][] = [
      [{ status: "Waiting", priority: 5 }, "needs-you"],
      // A permission prompt needs the user whatever the agent scored.
      [{ status: "Waiting", priority: 0 }, "needs-you"],
      [{ status: "Idle", priority: 4 }, "needs-you"],
      [{ status: "Idle", priority: 8 }, "needs-you"],
      [{ status: "Idle", priority: 3 }, "done"],
      [{ status: "Idle", priority: 0 }, "done"],
      [{ status: "Idle", priority: undefined }, "done"],
      [{ status: "Error", priority: 4 }, "stuck"],
      [{ status: "Running" }, "working"],
      [{ status: "Starting" }, "working"],
      [{ status: "Creating" }, "working"],
      [{ status: "Stopped" }, null],
      [{ status: "Unknown", priority: 1 }, null],
      [{ status: "Deleting" }, null],
      [{ status: "Idle", priority: 8, archived_at: "2026-01-01T00:00:00Z" }, null],
      [{ status: "Idle", priority: 8, snoozed_until: "2099-01-01T00:00:00Z" }, null],
      [{ status: "Idle", priority: 8, trashed_at: "2026-01-01T00:00:00Z" }, null],
    ];
    for (const [over, want] of cases) expect(sessionNeed(s(over)), JSON.stringify(over)).toBe(want);
  });

  it("gives a multi-session row its most pressing tag", () => {
    const ws = (...sessions: Partial<SessionResponse>[]) => ({ sessions: sessions.map(s) }) as unknown as Workspace;
    expect(workspaceNeed(ws({ status: "Running" }, { status: "Idle", priority: 7 }))).toBe("needs-you");
    expect(workspaceNeed(ws({ status: "Idle" }, { status: "Error" }, { status: "Running" }))).toBe("stuck");
    expect(workspaceNeed(ws({ status: "Idle" }, { status: "Running" }))).toBe("working");
    expect(workspaceNeed(ws({ status: "Stopped" }))).toBeNull();
  });
});
