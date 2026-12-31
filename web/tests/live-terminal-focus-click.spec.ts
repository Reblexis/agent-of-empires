import { test, expect, observeFor } from "./helpers/mockedTest";
import type { Page } from "@playwright/test";
import type { MockHandle } from "./helpers/terminal-mocks";
import { DESKTOP } from "./helpers/viewports";
import { expectScrollMode, liveTexts, openLiveTerminal, pushModeFrame, scroller } from "./helpers/liveTerminal";

// Real mouse input on the real focus: a dispatched pointer event would focus nothing by itself.
test.describe("Live terminal focus click (desktop)", () => {
  test.use(DESKTOP);

  const input = (page: Page) => page.getByLabel("Live terminal input").first();
  /** The button and the final letter of each forwarded report: press and motion end in M, release in m. */
  const reports = (h: MockHandle) =>
    liveTexts(h)
      .filter((s) => s.startsWith("\x1b[<"))
      .map((s) => s.replace(/^\x1b\[<(\d+);\d+;\d+/, "$1"));

  /** A full-screen mouse app on screen, with the focus in another field of the page. */
  async function mount(page: Page) {
    const handle = await openLiveTerminal(page);
    await pushModeFrame(handle, { altScreen: true, mouse: true, mouseSgr: true });
    await expectScrollMode(page, "forward");
    await page.evaluate(() => {
      const other = document.createElement("textarea");
      other.id = "elsewhere";
      other.style.cssText = "position:fixed;right:0;bottom:0;width:40px;height:20px";
      document.body.append(other);
      other.focus();
    });
    await expect(page.locator("#elsewhere")).toBeFocused();
    const box = (await scroller(page).boundingBox())!;
    return { handle, x: box.x + 40, y: box.y + 60 };
  }

  test("a click that focuses the terminal is not forwarded, the next one is", async ({ page }) => {
    const { handle, x, y } = await mount(page);
    await page.mouse.click(x, y);
    await expect(input(page)).toBeFocused();
    await observeFor(page, 300, async () => expect(reports(handle)).toEqual([]));
    await page.mouse.click(x, y);
    await expect.poll(() => reports(handle)).toEqual(["0M", "0m"]);
  });

  test("a drag that starts by focusing the terminal is forwarded whole", async ({ page }) => {
    const { handle, x, y } = await mount(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 120, y);
    await page.mouse.up();
    await expect.poll(() => reports(handle)).toEqual(["0M", "32M", "0m"]);
  });
});
