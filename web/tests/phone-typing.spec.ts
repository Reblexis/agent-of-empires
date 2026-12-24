import { test, expect } from "./helpers/mockedTest";
import { devices, type CDPSession, type Page } from "@playwright/test";
import { mockTerminalApis, type MockHandle } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";

// #3352: typing on an Android phone, through Blink's own composition rather than synthesized events. Android
// keyboards compose every word, and the page loses the keyboard's height when it opens.

const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
const KEYBOARD = { width: 412, height: 490 };
const NAV = 'nav[aria-label="Workspace views"]';
test.use({ ...pixel, viewport: { width: 412, height: 800 } });

const typedInto = (handle: MockHandle, start: number) =>
  handle.liveMessages
    .slice(start)
    .map((m) => m.toString("utf8"))
    .filter((m) => !m.startsWith("{"))
    .join("");

async function compose(cdp: CDPSession, word: string) {
  for (let i = 1; i <= word.length; i++)
    await cdp.send("Input.imeSetComposition", { text: word.slice(0, i), selectionStart: i, selectionEnd: i });
}

async function openSession(page: Page, tool: string, chat: boolean) {
  const handle = await mockTerminalApis(page, { tool, sessionFields: { title: "typing" } });
  const messages = Array.from({ length: 30 }, (_, i) => ({
    offset: i,
    role: i % 2 ? "assistant" : "user",
    text: `Message ${i}`,
  }));
  await page.route("**/api/sessions/*/reading?*", (r) => r.fulfill({ json: { available: chat, messages } }));
  await page.goto("/");
  await openMobileSidebar(page);
  await clickSidebarSession(page, "typing");
  if (chat) await expect(page.getByText("Message 29", { exact: true })).toBeInViewport();
  else await expect.poll(() => handle.liveMessages.length).toBeGreaterThan(0);
  return handle;
}

test("Terminal shows a word while the keyboard composes it, and a toolbar key keeps it", async ({ page }) => {
  const handle = await openSession(page, "claude", false);
  const cdp = await page.context().newCDPSession(page);
  await page.getByLabel("Live terminal input").focus();
  const start = handle.liveMessages.length;

  await compose(cdp, "helo");
  await expect.poll(() => typedInto(handle, start)).toBe("helo");
  // The keyboard corrects the word as it commits it.
  await cdp.send("Input.insertText", { text: "hello " });
  await expect.poll(() => typedInto(handle, start)).toBe("helo\x7flo ");

  await compose(cdp, "you");
  await page.locator("[data-terminal-toolbar]").getByRole("button", { name: "Escape" }).tap();
  await compose(cdp, "ok");
  await cdp.send("Input.insertText", { text: "ok" });
  await expect.poll(() => typedInto(handle, start)).toBe("helo\x7flo you\x1bok");
});

test("Chat keeps the newest message, the box and the keyboard while writing and sending", async ({ page }) => {
  await openSession(page, "claude", true);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/sessions/*/send", async (r) => {
    await held;
    await r.fulfill({ json: { sent: true, queued: true } });
  });
  const cdp = await page.context().newCDPSession(page);
  const field = page.getByLabel("Message", { exact: true });

  await field.tap();
  await page.setViewportSize(KEYBOARD);
  await expect(page.locator(NAV)).toBeHidden();
  await expect(page.getByText("Message 29", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("reading-send")).toBeInViewport({ ratio: 1 });

  await compose(cdp, "chekc");
  await cdp.send("Input.insertText", { text: "check this" });
  await expect(field).toHaveValue("check this");
  await page.getByTestId("reading-send").tap();
  await expect(page.getByTestId("reading-send")).toHaveAccessibleName("Sending");
  await expect(field).toBeFocused();
  await cdp.send("Input.insertText", { text: " and more" });
  release();
  await expect(field).toHaveValue("and more");
  await expect(field).toBeFocused();

  await page.setViewportSize({ width: 412, height: 800 });
  await expect(page.locator(NAV)).toBeVisible();
});

test("Chat lifts its box where the keyboard covers the page instead of shrinking it", async ({ page }) => {
  await openSession(page, "claude", true);
  await page.evaluate(() => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", { get: () => window.innerHeight - 310, configurable: true });
    vv.dispatchEvent(new Event("resize"));
  });
  const send = page.getByTestId("reading-send");
  await expect.poll(async () => (await send.boundingBox())!.y + (await send.boundingBox())!.height).toBeLessThan(490);
  await expect(page.getByText("Message 29", { exact: true })).toBeInViewport({ ratio: 1 });
});

test("a session opened in Chat does not take typing into a hidden field", async ({ page }) => {
  await openSession(page, "codex", true);
  await expect(page.locator("[data-keyboard-proxy]")).not.toBeFocused();
});
