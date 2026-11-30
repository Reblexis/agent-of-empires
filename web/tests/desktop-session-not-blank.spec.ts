import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession } from "./helpers/sidebar";

// Viktor, 2026-11-30: "the sessions in aoe arent loading its just blank". The phone Read view wrapped the
// desktop terminal in a block, so the flex-sized live terminal collapsed to zero height.
test.describe("Opening a session on desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  test("a session opened on desktop is not blank: the terminal fills the main pane", async ({ page }) => {
    await mockTerminalApis(page);
    await page.goto("/");
    await clickSidebarSession(page, "pinch-test");
    const pane = page.locator("[data-term=\"agent\"]").first();
    await pane.waitFor({ state: "attached", timeout: 10_000 });
    await expect.poll(async () => (await pane.boundingBox())?.height ?? 0).toBeGreaterThan(400);
    await expect(pane).toBeVisible();
  });
});
