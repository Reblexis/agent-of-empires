import { test, expect } from "./helpers/mockedTest";
import { makeLiveFrame, mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";

for (const phone of [false, true])
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      viewport: { width: phone ? 390 : 1280, height: 844 },
      hasTouch: phone,
      isMobile: phone,
    });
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
      const info = phone ? { model: "claude-sonnet-4-6", tokens: 0, measured_at: "2026-01-01T00:00:00Z" } : undefined;
      await page.route("**/api/sessions/*/reading?*", (r) => r.fulfill({ json: { available: true, messages, info } }));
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
      if (phone) {
        await page.setViewportSize({ width: 320, height: 844 });
        const model = page.getByText("claude-sonnet-4-6", { exact: true });
        await expect(model).toBeVisible();
        await page.getByLabel("Usage and limits").click();
        await expect(page.getByText("Input tokens · 0")).toBeVisible();
        expect(await model.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.getByRole("button", { name: "Open Terminal", exact: true }).click({ trial: true });
        await page.getByLabel("Usage and limits").click();
        await page.setViewportSize({ width: 390, height: 844 });
      }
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
      await expect
        .poll(() =>
          field.evaluate(
            (el: HTMLTextAreaElement) =>
              el.selectionStart === el.value.length && el.scrollHeight - el.scrollTop <= el.clientHeight + 1,
          ),
        )
        .toBe(true);
      await page.getByRole("button", { name: "Undo quote" }).click();
      await expect(field).toHaveValue("Original");
      await page.getByTestId("reading-picture").click();
      await page.getByRole("button", { name: "Workspace file" }).click();
      await expect(field).toHaveValue(/@$/);
      await field.fill("Save this for later");
      await page.getByRole("button", { name: "Queue", exact: true }).click();
      await expect(page.getByText("Up next · 1")).toBeVisible();
      await field.fill("Keep the next build private.");
      const initialField = await field.elementHandle();
      const mounted = async () => {
        expect(await initialField!.evaluate((el) => el.isConnected)).toBe(true);
        if (phone) await expect(page.getByRole("button", { name: /For you/ })).toHaveCount(1);
      };
      if (phone) {
        await expect(page.getByRole("button", { name: /For you/ })).toHaveCount(1);
        await page.getByRole("navigation", { name: "Workspace views" }).getByText("For you").click();
        await mounted();
        await page.getByRole("navigation", { name: "Workspace views" }).getByText("Chat").click();
        await expect(field).toHaveValue("Keep the next build private.");
        await mounted();
      }
      await page.getByTestId("reading-show-terminal").click();
      await expect(page.locator('[data-term="agent"]').first()).toBeVisible();
      await mounted();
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
        await mounted();
        await page.getByTestId("reading-show-terminal").click();
        await expect(page.locator('[data-term="agent"]').first()).toBeVisible();
        await mounted();
        await nav.getByText("Task info").click();
        await mounted();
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
        await expect(page.getByTestId("terminal-show-reading")).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("reading-show-terminal")).toHaveAttribute("aria-pressed", "false");
        await expect(chat).toHaveAttribute("aria-pressed", "true");
      } else await page.getByTestId("terminal-show-reading").click();
      await expect(field).toHaveValue("Keep the next build private.");
      await mounted();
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

    test("Codex prompt line and cursor do not drift on remount after Chat", async ({ page }) => {
      const handle = await mockTerminalApis(page, { tool: "codex", liveHistory: 66 });
      await page.route("**/api/sessions/*/reading?*", (r) =>
        r.fulfill({
          json: { available: true, messages: [{ role: "user", offset: 1, text: "Check the log" }] },
        }),
      );
      await page.goto("/");
      if (phone) await openMobileSidebar(page);
      await clickSidebarSession(page, "pinch-test");
      const activate = phone ? "tap" : "click";
      const open = async () => {
        await page.getByTestId("reading-show-terminal")[activate]();
        await handle.waitForLiveReady();
      };
      const position = () =>
        page.locator("[data-live-cursor]").evaluate(async (cursor) => {
          await new Promise(requestAnimationFrame);
          const row = cursor.closest("[data-live-content] > div")!;
          return {
            height: cursor.closest("[data-live-content]")!.parentElement!.clientHeight,
            line: row.getBoundingClientRect().top,
            cursor: cursor.getBoundingClientRect().top,
          };
        });
      await open();
      const input = page.getByLabel("Live terminal input");
      await input.blur();
      const before = await position();
      await input.focus();
      await expect(input).toBeFocused();
      expect(await position()).toEqual(before);

      if (phone) {
        // Mobile focus alone can leave the viewport unchanged. Only the soft keyboard occludes it.
        const inset = (px: number) =>
          page.evaluate((height) => {
            const viewport = window.visualViewport!;
            Object.defineProperty(viewport, "height", {
              configurable: true,
              value: innerHeight - height,
            });
            viewport.dispatchEvent(new Event("resize"));
          }, px);
        // The bottom bar of views makes room while the keyboard is open.
        const bar = (await page.getByRole("navigation", { name: "Workspace views" }).boundingBox())!.height;
        await inset(320);
        const raised = await position();
        const lostHeight = before.height - raised.height;
        expect(lostHeight).toBeGreaterThanOrEqual(320 - bar);
        expect(raised.line).toBe(before.line - lostHeight);
        expect(raised.cursor).toBe(before.cursor - lostHeight);
        await inset(0);
        await expect(input).toBeFocused();
        expect(await position()).toEqual(before);
        await input.blur();
        expect(await position()).toEqual(before);
        await input.focus();
        expect(await position()).toEqual(before);
        await page.route("**/api/planner/timeline", (route) => route.fulfill({ status: 503 }));
        await page.evaluate(() => fetch("/api/planner/timeline").then((response) => response.status));
        const error = page.getByRole("alert").filter({ hasText: "503" }).first();
        await expect(error).toBeVisible();
        const nav = page.getByRole("navigation", { name: "Workspace views" });
        const toggle = page.getByRole("group", { name: "View", exact: true });
        const bounds = await toggle.boundingBox();
        expect((await error.boundingBox())!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height);
        const keys = page.locator("[data-terminal-toolbar]");
        await expect(keys).toBeVisible();
        await expect
          .poll(
            () =>
              error.evaluate(
                (el) =>
                  el.getBoundingClientRect().bottom <=
                  document.querySelector("[data-terminal-toolbar]")!.getBoundingClientRect().top,
              ),
            { timeout: 1200 },
          )
          .toBe(true);
        await nav.getByText("Task info").tap();
        await expect(nav.getByText("Task info")).toHaveAttribute("aria-pressed", "true");
        await expect(error).toBeVisible();
        await nav.getByText("Chat").tap();
        await expect(nav.getByText("Chat")).toHaveAttribute("aria-pressed", "true");
        await expect(error).toBeVisible();
        await open();
      }
      await page.getByTestId("terminal-show-reading")[activate]();
      await expect(page.locator("[data-live-terminal]")).toHaveCount(0);
      await open();
      expect(await position()).toEqual(before);
      // The full download replaces a short window. At a fractional line height
      // a different number of rows changes where the browser rounds the scroll position.
      for (const history of [475, 476, 480, 484]) {
        await handle.pushLiveFrame(makeLiveFrame({ rows: handle.livePaneRows.at(-1)!, history, window: 4000 }));
        expect(await position()).toEqual(before);
      }
    });
  });
