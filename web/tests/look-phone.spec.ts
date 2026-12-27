import { devices, type Page } from "@playwright/test";
import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";

const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, viewport: { width: 390, height: 844 } });

/** Visible words whose contrast with the ground behind them is under the limit for their size, and what sticks out. */
const faults = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255] as const;
    };
    const over = (top: readonly number[], under: readonly number[]) =>
      [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!));
    const light = (c: readonly number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
        const v = c[i]! / 255;
        return sum + w * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0);
    const ground = (el: Element | null): readonly number[] => {
      if (!el) return [255, 255, 255];
      const own = rgba(getComputedStyle(el).backgroundColor);
      return own[3] === 1 ? own : over(own, ground(el.parentElement));
    };
    const found: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode.textContent!.trim();
      const el = walk.currentNode.parentElement!;
      // A disabled control may be faint, and the terminal draws its own colours.
      if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if (el.closest(":disabled, .sr-only, [aria-hidden=true], [data-term]")) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) continue;
      const style = getComputedStyle(el);
      const under = ground(el);
      const [a, b] = [light(over(rgba(style.color), under)), light(under)].sort((x, y) => y - x);
      const ratio = (a! + 0.05) / (b! + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) found.push(`${ratio.toFixed(2)} "${text.slice(0, 40)}"`);
    }
    return found;
  });

test("Charter on paper reads on a phone: For you, its details, Chat, the session list, Settings", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("aoe-web-settings", JSON.stringify({ look: "charter", lookTone: "day" }));
  });
  await mockTerminalApis(page, { tool: "claude", sessionFields: { title: "Assistant", for_you: 2 } });
  const at = new Date().toISOString();
  const card = { session_id: "pinch-test", session_title: "Assistant", posted_at: at, global_score: 6, score: 6 };
  const items = [
    { ...card, n: 1, state: "answer", line: "Which plan?", body: "Plan **A** or `B`.", options: ["Plan A"] },
    { ...card, n: 2, posted_at: "2026-12-24T07:00:00Z", state: "info", line: "Both plans ran", html_revision: "one" },
  ];
  const message = (id: string, stage: string) => ({
    id,
    session_id: card.session_id,
    n: 3,
    text: id,
    sent_at: at,
    stage,
  });
  const messages = [message("waiting", "queued"), message("there", "sent"), message("lost", "unknown")];
  await page.route("**/api/for-you", (r) => r.fulfill({ json: { items, messages } }));
  await page.route("**/for-you/html/one", (r) => r.fulfill({ contentType: "text/plain", body: "<p>Page</p>" }));
  const views = page.getByRole("navigation", { name: "Workspace views" });

  await page.goto("/");
  await expect(page.locator("html[data-look=charter][data-look-tone=day]")).toHaveCount(1);
  await expect(page.getByTestId("for-you-item")).toHaveCount(2);
  expect(await faults(page)).toEqual([]);
  await page.getByRole("button", { name: /^Sent messages/ }).tap();
  await expect(page.getByTestId("for-you-sent")).toHaveCount(3);
  expect(await faults(page)).toEqual([]);
  await views.getByRole("button", { name: /Chat/ }).tap();
  expect(await faults(page)).toEqual([]);
  await views.getByRole("button", { name: /Sessions/ }).tap();
  expect(await faults(page)).toEqual([]);
  // Settings asks for one profile's values (`?profile=`) and shows nothing without them and the schema.
  await page.route(/\/api\/settings(\/schema)?(\?.*)?$/, (r) =>
    r.fulfill({ json: r.request().url().includes("/schema") ? [] : { theme: {} } }),
  );
  await page.goto("/settings/theme");
  await expect(page.getByText("Look", { exact: true }).first()).toBeVisible();
  expect(await faults(page)).toEqual([]);
  // The document's own window wears the look too.
  await page.goto("/for-you/pinch-test/one");
  await expect(page.getByRole("heading", { name: "Both plans ran" })).toBeVisible();
  await expect(page.locator("html[data-look=charter][data-look-tone=day]")).toHaveCount(1);
  expect(await faults(page)).toEqual([]);
});
