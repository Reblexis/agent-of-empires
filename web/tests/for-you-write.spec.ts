import { test, expect } from "./helpers/mockedTest";
import { devices } from "@playwright/test";
import { mockTerminalApis } from "./helpers/terminal-mocks";

const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, viewport: { width: 412, height: 800 } });

test("For you on a phone: write without a card, one box at a time, above the keyboard", async ({ page }) => {
  await mockTerminalApis(page, { tool: "claude", sessionFields: { title: "Assistant", for_you: 1 } });
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i}`).join("\n\n");
  const item = {
    session_id: "pinch-test",
    session_title: "Assistant",
    n: 386,
    posted_at: "2026-12-24T07:00:00Z",
    state: "answer",
    score: 6,
    global_score: 6,
    line: "Plan",
    body,
    options: ["Yes"],
  };
  await page.route("**/api/for-you", (r) => r.fulfill({ json: { items: [item], messages: [] } }));
  const sent: { id: string; message: string }[] = [];
  await page.route("**/for-you/message", (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { n: 387, stage: "queued" } });
  });
  const answered: string[] = [];
  await page.route("**/for-you/answer", (r) => {
    answered.push(r.request().postDataJSON().message);
    return r.fulfill({ json: { sent: true, stage: "sent" } });
  });
  await page.goto("/");
  // Home on a phone is the Assistant's For you, with its name as the session picker.
  await expect(page).toHaveURL(/\/session\/pinch-test$/);
  await expect(page.getByLabel("Session", { exact: true })).toHaveValue("pinch-test");

  const box = page.getByLabel("Write to a session");
  await expect(box).toBeInViewport({ ratio: 1 });
  await expect(box).toHaveAttribute("placeholder", "Write to Assistant");
  await expect(page.getByLabel("To", { exact: true })).toHaveCount(0);
  // A tap on a button of the folded box lands on that button.
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add picture" }).last().tap();
  await chooser;
  await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(1);
  await box.tap();
  await page.setViewportSize({ width: 412, height: 490 });
  await expect(page.locator('nav[aria-label="Workspace views"]')).toBeHidden();
  await page.keyboard.type("first");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  expect(sent).toEqual([]);
  const send = page.getByRole("form", { name: "Write without a card" }).getByRole("button", { name: "Send" });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.tap();
  await expect.poll(() => sent.map((m) => m.message)).toEqual(["first\nsecond"]);
  await expect(box).toBeFocused();

  const answer = page.getByLabel("Answer", { exact: true });
  await answer.focus();
  await expect(box).toBeHidden();
  await expect(answer).toBeInViewport({ ratio: 1 });
  // The box comes back only after the tap that leaves the card, so that tap still lands.
  await page.getByRole("button", { name: "Yes", exact: true }).tap();
  await expect.poll(() => answered).toEqual(['Re "Plan": Yes']);
  await expect(box).toBeVisible();
});
