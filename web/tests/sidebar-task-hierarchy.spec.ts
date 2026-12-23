import { test, expect } from "./helpers/mockedTest";
import { installSidebarMocks } from "./helpers/sidebarMocks";
import { openMobileSidebar } from "./helpers/sidebar";
test.use({ hasTouch: true });
for (const width of [1280, 390, 320])
  test("By task keeps the hierarchy and session links at width " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => {
      localStorage.setItem("aoe-sidebar-width", "371");
      localStorage.setItem("aoe-sidebar-axis-v2", "task");
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const now = Date.now();
    const date = (n: number) => new Date(now + n * 60000).toISOString().slice(0, 16);
    const tasks = [
      "Plan an example release",
      "Review the release schedule and open questions",
      "Check the release notes",
      "Test layout at narrower widths",
      "Update the help pages",
      "Verify links in the new release",
    ].map((title, i) => ({
      title,
      number: i === 2 ? 3003 : i + 1,
      id: "t" + i,
      parent: [null, null, 2, 1, 1, 1][i],
      status: i === 2 ? "done" : "open",
      type: i ? "worker" : "controller",
      progress: [55, 20, 100, 100, 45, 75][i],
      startDate: date(-48),
      dueDate: date(42),
      ownMinutes: i ? 0 : 28,
      doneWhen: "Check the layout. All details are visible.",
      description: i === 0 ? "A test description. Intended: #2 and #3003." : "A test description.",
    }));
    await installSidebarMocks(page, {
      sessions: tasks.map((t, i) => ({
        id: "s" + i,
        title: "Session " + i,
        project_path: "/tmp/s" + i,
        branch: null,
        fields: { task: t.number, status: i === 1 ? "Running" : "Idle", parent_session_id: i ? "s0" : null },
      })),
    });
    await page.route("**/api/planner/timeline*", (r) =>
      r.fulfill({ json: { tasks, timeZone: "UTC", fetchedAt: new Date().toISOString(), truncated: false } }),
    );
    await page.goto("/session/s0");
    if (width < 660) await openMobileSidebar(page);

    const list = page.getByTestId("task-card-list");
    await expect(list.getByText("Controller")).toBeVisible({ timeout: 8000 });
    const titles = list.getByTestId("task-card-title");
    await expect(titles).toHaveCount(tasks.length);
    const controller = list.locator('section[data-task="1"]');
    const worker = controller.locator('section[data-task="2"]');
    await expect(worker).toHaveCount(1);
    await expect(worker.locator('section[data-task="3003"]')).toHaveCount(1);
    await expect.poll(() => list.evaluate((el) => el.getBoundingClientRect().left)).toBe(0);
    const geometry = await titles.evaluateAll((nodes) =>
      nodes.slice(0, 3).map((el) => [Math.round(el.getBoundingClientRect().left), getComputedStyle(el).fontSize]),
    );
    expect(geometry).toEqual([40, 56, 72].map((x) => [x, width < 660 ? "14px" : "13px"]));
    await expect(list.getByTestId("task-card-done-when")).toHaveCount(0);
    expect(
      await list.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth),
    ).toBe(true);
    await expect(list.getByTestId("task-window-bar")).toHaveCount(1);
    const leaf = list.locator('section[data-task="3003"]');
    await expect(leaf.getByTestId("task-card-toggle")).toHaveCount(0);
    await expect(leaf.locator("[aria-expanded]")).toHaveCount(0);
    const number = leaf.getByRole("button", { name: "Task details #3003" });
    const line = await leaf
      .locator('[data-testid="task-card-number"], [data-testid="task-card-meta"], [aria-label="Done"]')
      .evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return r.y + r.height / 2;
        }),
      );
    expect(line).toHaveLength(3);
    expect(Math.max(...line) - Math.min(...line)).toBeLessThan(3);
    if (width < 660) await number.tap();
    else await number.press("Enter");
    await expect(leaf.getByTestId("task-card-details")).toContainText("A test description.");
    await expect(leaf.getByText(/All details are visible/)).toBeVisible();
    await expect(page).toHaveURL(/session\/s0/);
    await number.click();
    await expect(leaf.getByTestId("task-card-details")).toHaveCount(0);
    await list.getByTestId("task-card-number").first().click();
    await expect(list.getByText(/A test description/).first()).toBeVisible();
    const toggle = list.getByTestId("task-card-toggle").first();
    await toggle.click();
    await expect(list.getByText("Worker")).toHaveCount(0);
    await toggle.click();
    await titles.nth(1).click();
    await expect(page).toHaveURL(/session\/s1/);
    if (width < 660) await openMobileSidebar(page);
    await expect(list.locator("[data-active-session-row]")).toContainText("Worker");
    await expect(list.getByText("Controller")).toBeVisible();
    const path = list.locator("[data-on-path=true]");
    await expect(path).toHaveCount(2);
    const fork = list.locator("path[data-selected-fork]");
    await expect(fork).toHaveAttribute("d", /^M.+Q.+H/);
    const trail = page.getByRole("navigation", { name: "Task path" });
    await expect(trail).toContainText("#1");
    await expect(trail).toContainText("#2");
    await toggle.click();
    await expect(path).toHaveCount(1);
    await expect(fork).toHaveAttribute("d", "");
    await expect(trail).toContainText("#2");
    await expect(page).toHaveURL(/session\/s1/);
    await toggle.click();
    await list.locator('section[data-task="4"]').getByTestId("task-card-title").click();
    await expect(page).toHaveURL(/session\/s3/);
    if (width < 660) {
      const nav = page.getByRole("navigation", { name: "Workspace views" });
      await page.evaluate(() => {
        window.addEventListener(
          "aoe:show-chat",
          () => {
            document.body.dataset.chatRequested = document.querySelector(
              '[aria-label="Workspace views"] [aria-pressed=true]',
            )?.textContent;
          },
          { once: true },
        );
      });
      for (const label of ["Task info", "Timeline", "For you", "Chat", "Sessions"]) {
        const tab = nav.getByRole("button", { name: label });
        await tab.tap();
        await expect(tab).toHaveAttribute("aria-pressed", "true");
        if (label === "Chat") await expect(page.locator("body")).toHaveAttribute("data-chat-requested", "Chat");
      }
    }
    await expect(list.locator('section[data-task="2"][data-on-path=true]')).toHaveCount(0);
    await expect(list.locator('section[data-task="4"][data-on-path=true]')).toHaveCount(1);
    await expect(path).toHaveCount(2);
    if (width === 1280) {
      await trail.getByRole("link", { name: "#1", exact: true }).click();
      await expect(page).toHaveURL(/session\/s0/);
      await page.setViewportSize({ width: 660, height: 844 });
      await expect(page.getByTestId("pane-tab-taskinfo")).toHaveCount(0);
      await page.getByTestId("pane-toggle-taskinfo").click();
      await expect(page.getByTestId("pane-tab-taskinfo")).toHaveAttribute("aria-selected", "true");
      await page.getByRole("button", { name: "Close panel overlay" }).click({ position: { x: 5, y: 5 } });
      await expect(page.getByTestId("pane-tab-taskinfo")).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(660);
    }
    // The block and its child leave the timeline while both sessions remain visible.
    tasks.splice(0, 2);
    await page.goto("/session/s1");
    if (width < 660) await openMobileSidebar(page);
    await expect(worker).toHaveCount(1, { timeout: 3000 });
    await expect(list.locator('section[data-task="2"]')).toHaveCount(1);
    await expect(controller).toHaveAttribute("data-on-path", "true");
    await expect(list.getByText("Controller")).toHaveCount(0);
    const search = page.getByPlaceholder("Search sessions");
    await search.fill("Session 1");
    await expect(controller).toHaveCount(0);
    await expect(list.locator('section[data-task="2"]')).toHaveAttribute("data-level", "0");
    await search.fill("");
    await expect(worker).toHaveCount(1);
    expect(errors).toEqual([]);
  });

for (const width of [1280, 390])
  test(
    "clicking a task name opens its favorited session instead of selecting text at width " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(() => localStorage.setItem("aoe-sidebar-axis-v2", "task"));
      await installSidebarMocks(page, {
        sessions: [
          {
            id: "daily",
            title: "Daily goals",
            project_path: "/tmp/daily",
            branch: null,
            fields: { task: 3182, favorited: true },
          },
          {
            id: "block",
            title: "Block 1",
            project_path: "/tmp/block",
            branch: null,
            fields: { task: 3210, parent_session_id: "daily" },
          },
        ],
      });
      const tasks = [3182, 3210, 3181].map((number, i) => ({
        number,
        id: "t" + number,
        title: ["Planning (with the Telarchy evaluation)", "Block 1", "Parent without a session"][i]!,
        type: "controller",
        status: "open",
        parent: number === 3182 ? 3181 : null,
        description: "Test criteria",
      }));
      await page.route("**/api/planner/timeline*", (r) =>
        r.fulfill({ json: { tasks, timeZone: "UTC", fetchedAt: new Date().toISOString(), truncated: false } }),
      );
      await page.goto("/session/block");
      if (width < 660) await openMobileSidebar(page);
      const owner = page.getByTestId("sidebar-favorites-section").getByRole("link", { name: /Daily goals/ });
      await expect(owner).toHaveAttribute("href", "/session/daily");
      const heading = page.locator('section[data-task="3181"]').getByTestId("task-card-header").first();
      await expect(heading.getByText("No visible session")).toBeVisible();
      await expect(heading.getByRole("link")).toHaveCount(0);
      await heading.getByText("Parent without a session").click();
      await expect(page).toHaveURL(/session\/block$/);
      const parent = page.locator('section[data-task="3182"]');
      const child = parent.locator('section[data-task="3210"]');
      await expect(child).toBeVisible();
      await expect(parent.getByTestId("sidebar-session-row")).toHaveCount(1);
      const number = parent.getByRole("button", { name: "Task details #3182" });
      await number.click();
      await expect(number).toHaveAttribute("aria-pressed", "true");
      const toggle = parent.getByTestId("task-card-toggle").first();
      await toggle.click();
      await expect(child).toHaveCount(0);
      await expect(page).toHaveURL(/session\/block$/);
      const title = parent.getByTestId("task-card-title");
      await expect(title).toHaveText(tasks[0]!.title);
      if (width < 660) await title.tap();
      else await title.click();
      await expect(page).toHaveURL(/session\/daily$/);
      if (width < 660) await openMobileSidebar(page);
      await expect(title).toHaveCSS("user-select", "none");
      await expect(parent.getByRole("link", { name: tasks[0]!.title })).toHaveAttribute("href", "/session/daily");
      await expect(parent).toHaveAttribute("data-on-path", "true");
      await expect(owner).toHaveAttribute("aria-current", "page");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
    },
  );
