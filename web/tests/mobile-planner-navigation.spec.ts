import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";
test.use({ viewport: { width: 349, height: 844 }, hasTouch: true, isMobile: true });
for (const tool of ["claude", "codex"])
  for (const status of [200, 503])
    test(tool + " phone navigation remains usable with planner " + status, async ({ page }) => {
      const handle = await mockTerminalApis(page, { tool, sessionFields: { task: 12, title: tool + " demo" } });
      const date = (n: number) => new Date(Date.now() + n * 60000).toISOString().slice(0, 16);
      const task = {
        id: "a",
        number: 12,
        status: "open",
        type: "worker",
        title: "Review sample notes",
        startDate: date(-20),
        dueDate: date(30),
        description: "Private sample.",
      };
      const requests: number[] = [],
        errors: string[] = [],
        sends: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("request", (r) => {
        if (r.url().includes("/send")) sends.push(r.url());
      });
      await page.route("**/api/planner/timeline*", (r) => {
        requests.push(status);
        return r.fulfill({
          status,
          json:
            status === 200
              ? { tasks: [task], timeZone: "UTC", fetchedAt: new Date().toISOString(), truncated: false }
              : { error: "Unavailable" },
        });
      });
      await page.route("**/api/sessions/*/reading?*", (r) =>
        r.fulfill({ json: { available: true, messages: [{ role: "user", text: "Check sample notes", offset: 1 }] } }),
      );
      await page.route("**/for-you", (r) =>
        r.fulfill({
          json: {
            items: [
              {
                session_id: "pinch-test",
                session_title: "Sample",
                n: 1,
                global_score: 5,
                state: "info",
                score: 5,
                line: "Review sample card",
                body: "Sample body",
                posted_at: new Date().toISOString(),
              },
            ],
          },
        }),
      );
      await page.goto("/");
      await openMobileSidebar(page);
      await clickSidebarSession(page, tool + " demo");
      const field = page.getByLabel("Message", { exact: true });
      await field.fill("Keep draft " + tool);
      const original = await field.elementHandle();
      await page.getByTestId("reading-show-terminal").tap();
      await handle.waitForLiveReady();
      const nav = page.getByRole("navigation", { name: "Workspace views" });
      const toast = page.getByRole("alert").filter({ hasText: "503" }).first();
      const check = async () => {
        if (status === 503) await expect(toast).toBeVisible({ timeout: 800 });
        else await expect(toast).toHaveCount(0);
      };
      if (!requests.length || (status === 503 && !(await toast.isVisible())))
        expect(await page.evaluate(() => fetch("/api/planner/timeline").then((r) => r.status))).toBe(status);
      await check();
      if (status === 503) {
        const controls = page.locator('[data-arrow-joystick], [aria-label="Open keyboard"]');
        await expect(controls).toHaveCount(2);
        await expect
          .poll(
            () =>
              controls.evaluateAll((nodes) =>
                nodes.map((n) => {
                  const b = n.getBoundingClientRect();
                  return n.contains(document.elementFromPoint(b.x + b.width / 2, b.bottom - 1));
                }),
              ),
            { timeout: 900 },
          )
          .toEqual([true, true]);
        const message = toast.locator("span").first();
        await expect(message).toHaveText("Server error 503 from /api/planner/timeline");
        await expect(message).toBeInViewport({ ratio: 1 });
        expect(
          await message.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        ).toBe(true);
        const dismiss = toast.getByRole("button", { name: "Dismiss" });
        const size = await dismiss.boundingBox();
        expect(Math.min(size!.width, size!.height)).toBeGreaterThanOrEqual(40);
        const toggle = page.getByRole("group", { name: "View", exact: true });
        const bounds = await toggle.boundingBox();
        expect((await toast.boundingBox())!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height);
      }
      const assertNav = async () => {
        await check();
        const hits = await nav.locator("button").evaluateAll((nodes) =>
          nodes.map((n) => {
            const b = n.getBoundingClientRect();
            return n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
          }),
        );
        expect(hits).toEqual([true, true, true, true, true]);
        if (status === 503)
          expect(
            await toast.evaluate(
              (el) =>
                el.getBoundingClientRect().bottom <=
                document.querySelector('[aria-label="Workspace views"]')!.getBoundingClientRect().top,
            ),
          ).toBe(true);
      };
      for (const label of ["Task info", "Timeline", "For you", "Chat", "Sessions"]) {
        await assertNav();
        const button = nav.getByText(label, { exact: true });
        await button.tap({ timeout: 1200 });
        await expect(button).toHaveAttribute("aria-pressed", "true");
        if (label === "Task info")
          await expect(page.getByTestId("task-info")).toContainText(
            status === 200 ? task.title : "Task details unavailable",
          );
        if (label === "Timeline") {
          await expect(page.getByTestId("planner-timeline")).toContainText(
            status === 200 ? task.title : "Timeline unavailable",
          );
        }
        if (label === "For you") await expect(page.getByTestId("for-you-item")).toContainText("Review sample card");
        if (label === "Chat") {
          await expect(field).toBeVisible();
          await expect(field).toHaveValue("Keep draft " + tool);
          expect(await original!.evaluate((n) => n.isConnected)).toBe(true);
        }
        if (label === "Sessions") await expect(page.getByTestId("sidebar-session-row").first()).toBeInViewport();
        await check();
      }
      if (status === 503) {
        const first = await toast.elementHandle();
        await toast.getByRole("button", { name: "Dismiss" }).tap({ timeout: 1000 });
        await expect.poll(() => first!.evaluate((n) => n.isConnected), { timeout: 800 }).toBe(false);
        await expect(nav.getByText("Sessions")).toHaveAttribute("aria-pressed", "true");
      }
      expect(errors).toEqual([]);
      expect(sends).toEqual([]);
      expect(handle.liveInput).toEqual([]);
      expect(requests.length).toBeGreaterThan(0);
    });
