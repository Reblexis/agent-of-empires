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
      const activity = page.locator("details").filter({ hasText: "Worked for 1m 11s" });
      await activity.locator(":scope > summary").click();
      const read = activity.locator("details").filter({ has: page.locator("summary", { hasText: /^Read$/ }) });
      const result = read.getByText("Release hash matches running process.", { exact: true });
      await expect(read).toBeVisible();
      await expect(result).toBeHidden();
      await read.locator(":scope > summary").click();
      await expect(result).toBeVisible();
      await expect(activity.getByText("Bash", { exact: true })).toBeVisible();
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
        await expect(page.getByRole("button", { name: /For you/ })).toHaveCount(1);
        await page.getByRole("navigation", { name: "Workspace views" }).getByText("For you").click();
        await page.getByRole("navigation", { name: "Workspace views" }).getByText("Chat").click();
        await expect(field).toHaveValue("Keep the next build private.");
      }
      await page.getByTestId("reading-show-terminal").click();
      await expect(page.locator('[data-term="agent"]').first()).toBeVisible();
      if (phone) {
        const nav = page.getByRole("navigation", { name: "Workspace views" });
        await expect(nav.getByText("Chat")).toHaveAttribute("aria-pressed", "true");
        await page.evaluate(() => {
          window.addEventListener(
            "aoe:show-chat",
            (event) => {
              document.body.dataset.chatEvent = event.constructor.name;
            },
            { once: true },
          );
        });
        await nav.getByText("Chat").tap();
        await expect(page.locator("body")).toHaveAttribute("data-chat-event", "CustomEvent");
        await expect(field).toHaveValue("Keep the next build private.");
        await page.getByTestId("reading-show-terminal").click();
        await expect(page.locator('[data-term="agent"]').first()).toBeVisible();
        await nav.getByText("Task info").click();
        const chat = nav.getByText("Chat");
        const cancelled = await nav.evaluate(async (bar) => {
          const buttons = Array.from(bar.querySelectorAll("button"));
          let requests = 0;
          const count = () => requests++;
          window.addEventListener("aoe:show-chat", count);
          buttons.find((b) => b.textContent === "Chat")!.click();
          buttons.find((b) => b.textContent === "Task info")!.click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          window.removeEventListener("aoe:show-chat", count);
          return requests;
        });
        expect(cancelled).toBe(0);
        await chat.evaluate((button) => {
          button.addEventListener(
            "click",
            () => {
              let frameStarted = false;
              requestAnimationFrame(() => {
                frameStarted = true;
              });
              window.addEventListener(
                "aoe:show-chat",
                () => {
                  document.body.dataset.chatTiming =
                    frameStarted && button.getAttribute("aria-pressed") === "true" ? "active" : "early";
                },
                { once: true },
              );
            },
            { capture: true, once: true },
          );
        });
        await chat.click();
        await expect(page.locator("body")).toHaveAttribute("data-chat-timing", "active");
        await expect(field).toBeVisible();
        await expect(page.locator('[data-term="agent"]')).toHaveCount(0);
      } else await page.getByTestId("terminal-show-reading").click();
      await expect(field).toHaveValue("Keep the next build private.");
      await expect(result).toBeVisible();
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
