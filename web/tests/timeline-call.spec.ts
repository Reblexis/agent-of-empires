import { test, expect } from "./helpers/mockedTest";
import { installSidebarMocks } from "./helpers/sidebarMocks";

for (const width of [1280, 390]) {
  test("a scheduled call inside background work needs no expansion at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await installSidebarMocks(page, {
      sessions: [{ id: "s0", title: "Example", project_path: "/tmp/s0", branch: null }],
    });
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const tasks = [
      { number: 2037, title: "Project", type: "worker" },
      { number: 2306, title: "Background", type: "worker", parent: 2037 },
      {
        number: 3217,
        title: "Evening call",
        type: "controller",
        parent: 2306,
        startDate: tomorrow + "T18:00",
        dueDate: tomorrow + "T18:30",
      },
    ].map((t) => ({ ...t, id: String(t.number), status: "open" }));
    await page.route("**/api/planner/timeline*", (r) =>
      r.fulfill({ json: { tasks, timeZone: "UTC", fetchedAt: new Date().toISOString(), truncated: false } }),
    );
    await page.goto("/session/s0");
    if (width < 660)
      await page.locator('[aria-label="Workspace views"]').getByText("Timeline", { exact: true }).click();
    else await page.getByTestId("pane-tab-timeline").click();
    const call = page.getByRole("region", { name: "Now and next" }).getByTestId("timeline-task-3217");
    await expect(call).toBeVisible();
    await expect(call).toContainText("Evening call");
    await expect(call).toContainText("18:00");
    await expect(page.getByTestId("timeline-task-2306")).toHaveCount(0);
  });
}
