import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";

for (const phone of [false, true])
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 950 },
      hasTouch: phone,
      isMobile: phone,
    });
    test("saved Utility opens the full forecast and linked work opens in place", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { task: 12 } });
      const task = {
        id: "a",
        number: 12,
        title: "Block 2: Review the launch",
        type: "controller",
        responsible: "Morgan",
        status: "open",
        startDate: null,
        dueDate: "2025-05-14T14:00",
        priority: null,
        description:
          "Done when the window ends and Morgan confirms the work. Review at 13:45. Work in this block: #23.\n\nSee #23.",
        createdAt: "2025-05-14T14:00:00Z",
      };
      const tasks = [
        task,
        {
          ...task,
          id: "b",
          number: 23,
          title: "Review the invitation",
          description: "Done when: Ready.",
          type: "worker",
        },
      ];
      await page.route("**/api/planner/timeline*", (r) =>
        r.fulfill({ json: { tasks, timeZone: "UTC", fetchedAt: new Date().toISOString(), truncated: false } }),
      );
      const terms = ["Fears[2027-01-01]", "Discipline[2027-03-01]"];
      const estimate = {
        at: new Date().toISOString(),
        session: "pinch-test",
        terms,
        stop: [600, 420],
        finish: [592, 432],
      };
      await page.route("**/api/task-utility/*", (r) =>
        r.fulfill({
          json: {
            source: 23,
            utility: {
              terms: [
                { weight: 90, metric: "Fears", date: "2027-01-01", inverse: true },
                { weight: 45, metric: "Discipline", date: "2027-03-01" },
              ],
              divisor: 800,
              pricedBy: { number: 638 },
            },
            terms,
            estimate,
            asked: null,
            next_at: new Date(Date.now() + 600000).toISOString(),
            can_refresh: true,
          },
        }),
      );
      await page.addInitScript(() => {
        localStorage.setItem("aoe-mobile-panel", "utility");
        const layout = {
          right: [{ tabs: ["context", "inbox", "utility", "timeline"], active: "utility", width: 410 }],
          bottom: [],
          nextTerminalIndex: 7,
          closedPlugins: [],
          collapsed: {},
        };
        localStorage.setItem(
          "aoe-pane-layout-v2",
          JSON.stringify({
            version: 2,
            starterTabsRemoved: true,
            template: layout,
            sessions: { "pinch-test": layout },
            preferredTab: "utility",
          }),
        );
      });
      await page.goto("/session/pinch-test");
      const pane = page.getByTestId("utility-pane");
      await page.route("**/api/task-utility/12/refresh", (r) => r.fulfill({ status: 202, json: {} }));
      await expect(pane.getByRole("img")).toBeVisible();
      for (const label of [
        "600 → 592",
        "420 → 432",
        "Stop now",
        "Finish",
        "68.63",
        "70.20",
        "+1.58",
        "proposal #638",
        "Refreshed",
        "Next",
        "Refresh",
      ])
        await expect(pane).toContainText(label);
      const info = page.getByTestId("task-info");
      const refresh = page.waitForRequest(
        (r) => r.method() === "POST" && r.url().endsWith("/api/task-utility/12/refresh"),
      );
      await pane.getByRole("button", { name: "Refresh" }).click();
      await refresh;
      await expect(info).toContainText("Inherited from #23");
      expect(await info.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      const ref = info.getByRole("link", { name: /Review the invitation/ });
      if (phone) await ref.tap();
      else {
        await ref.hover();
        await expect(info.getByTestId("task-hover-card")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(info.getByTestId("task-hover-card")).toHaveCount(0);
        await ref.focus();
        await expect(info.getByTestId("task-hover-card")).toBeVisible();
        await page.keyboard.press("Enter");
      }
      await expect(info.getByRole("heading", { name: "Review the invitation" })).toBeVisible();
      await info.getByRole("link", { name: /← #12/ }).click();
      await expect(info.getByRole("heading", { name: task.title })).toBeVisible();
      await info.getByText("Task notes").click();
      await expect(info.locator("details").getByRole("link", { name: "#23" })).toHaveCount(2);
      if (!phone) {
        const note = info.locator("details").getByRole("link", { name: "#23" }).last();
        await note.hover();
        await expect(info.getByTestId("task-hover-card")).toBeInViewport({ ratio: 0.9, timeout: 1800 });
      }
    });
  });
