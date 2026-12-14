import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";

for (const phone of [false, true])
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({ viewport: { width: phone ? 390 : 1280, height: 844 }, hasTouch: phone, isMobile: phone });
    test("Chat keeps history and draft across a live Terminal switch and submits once", async ({ page }) => {
      await mockTerminalApis(page, {
        tool: phone ? "claude" : "codex",
        sessionFields: { title: "Deploy verified AoE sidebar build" },
      });
      const messages = [
        {
          offset: 1,
          role: "user",
          text: "Read #2755 deployment record. #2765 is staging privately on 53c5b4635. No second install planned.",
          timestamp: 1797199320000,
        },
        {
          offset: 2,
          role: "assistant",
          text: "I’ll check the #2755 deployment record and leave #2765 in private staging.",
          timestamp: 1797199321000,
          tools: [{ name: "Read", result: "Release hash matches running process." }, { name: "Bash" }],
        },
        {
          offset: 3,
          role: "assistant",
          text: "The release hash matches the running process. All 87 protected session IDs are unchanged.\n\n> **✓ DONE, CLOSE ME**\n> The sidebar build is live.",
          timestamp: 1797199392000,
        },
      ];
      await page.route("**/api/sessions/*/reading?*", (r) => r.fulfill({ json: { available: true, messages } }));
      const sent: string[] = [];
      await page.route("**/api/sessions/*/send", (r) => {
        const { message, delivery_id } = r.request().postDataJSON();
        sent.push(delivery_id);
        messages.push({ role: "user", text: message, offset: 4, timestamp: Date.now() });
        return r.fulfill({ json: { sent: true, queued: true } });
      });
      await page.goto("/");
      if (phone) await openMobileSidebar(page);
      await clickSidebarSession(page, "Deploy verified AoE sidebar build");
      const field = page.getByLabel("Message", { exact: true });
      await expect(page.getByTestId("reading-user")).toBeVisible();
      await page.getByText("Worked for 1m 11s").click();
      await page.getByText("Read", { exact: true }).click();
      await expect(page.getByText("Release hash matches running process.", { exact: true })).toBeVisible();
      await field.fill("Original");
      await page.getByTestId("reading-user").evaluate((el) => {
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.addRange(range);
      });
      await expect(page.getByRole("button", { name: "Quote selection", exact: true })).toBeVisible();
      await page.getByTestId("reading-picture").click();
      await page.getByRole("button", { name: "Quote selection" }).click();
      await expect(field).toHaveValue(/^Original\n\n> Read #2755 deployment record/);
      await page.getByRole("button", { name: "Undo quote" }).click();
      await expect(field).toHaveValue("Original");
      await page.getByTestId("reading-picture").click();
      await page.getByRole("button", { name: "Workspace file" }).click();
      await expect(field).toHaveValue(/@$/);
      await field.fill("Save this for later");
      await page.getByRole("button", { name: "Queue", exact: true }).click();
      await expect(page.getByText("Up next · 1")).toBeVisible();
      await field.fill("Keep the next build private.");
      if (phone) {
        await page.getByTestId("show-for-you").click();
        await page.getByTestId("terminal-show-reading").filter({ visible: true }).click();
        await expect(field).toHaveValue("Keep the next build private.");
      }
      await page.getByTestId("reading-show-terminal").click();
      await expect(page.locator('[data-term="agent"]').first()).toBeVisible();
      await page.getByTestId("terminal-show-reading").click();
      await expect(field).toHaveValue("Keep the next build private.");
      await expect(page.getByText("Release hash matches running process.", { exact: true })).toBeVisible();
      await expect(page.getByText("Save this for later")).toBeVisible();
      await page.getByLabel("Remove prompt 1").click();
      expect(sent).toHaveLength(0);
      await page.getByTestId("reading-send").click();
      await expect(field).toHaveValue("");
      await expect(page.getByText("Queued", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Keep the next build private.", { exact: true })).toHaveCount(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toBeTruthy();
    });
  });
