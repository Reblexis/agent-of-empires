import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";

for (const phone of [false, true])
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({ viewport: { width: phone ? 320 : 1440, height: 844 }, hasTouch: phone, isMobile: phone });
    // Global is hidden behind this flag (docs/guides/session-for-you.md); these tests still drive it.
    test.beforeEach(({ page }) => page.addInitScript(() => localStorage.setItem("aoe.forYouGlobal", "1")));
    test("an option tap must not drop edited form fields", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      const posted_at = "2026-12-22T09:57:15Z";
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 327,
        posted_at,
        state: "answer",
        score: 8,
        global_score: 8,
        line: "Plan",
        html_revision: "one",
        options: ["Go ahead"],
      };
      const posts: unknown[] = [];
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await page.route("**/for-you/html/one", (r) =>
        r.fulfill({
          contentType: "text/plain",
          body: '<style>body{min-height:2200px}</style><input name="plan" data-aoe-reply><input type="checkbox" name="B" data-aoe-reply>',
        }),
      );
      await page.route("**/for-you/answer", (r) => {
        posts.push(r.request().postDataJSON());
        return r.fulfill({ json: { sent: true } });
      });
      await page.goto("/");
      if (phone) await openMobileSidebar(page);
      await clickSidebarSession(page, "pinch-test");
      if (phone)
        await page
          .getByRole("navigation", { name: "Workspace views" })
          .getByRole("button", { name: /For you/ })
          .click();
      const card = page.getByTestId("for-you-item").filter({ hasText: "Plan" });
      const doc = card.frameLocator("iframe").frameLocator("iframe");
      const field = doc.locator('[name="plan"]');
      await expect(field).toBeVisible();
      const unsent = card.getByText("Unsent changes");
      await expect(unsent).toHaveCount(0);
      await field.fill(" A ✓ ");
      const send = card.getByRole("button", { name: "Send form" });
      await expect(unsent).toBeInViewport();
      const reviews: string[] = [];
      page.on("dialog", async (d) => {
        reviews.push(d.message());
        if (reviews.length === 1) await d.dismiss();
        else await d.accept();
      });
      const option = card.getByRole("button", { name: "Go ahead" });

      await card.evaluate((el) => (el.closest("[data-for-you-scroll]")!.scrollTop += 550));
      await expect(send).toBeInViewport({ ratio: 1 });
      await send.click();
      await expect.poll(() => reviews.length).toBe(1);
      await expect(unsent).toBeVisible();
      expect(posts).toHaveLength(0);
      if (phone) await option.tap();
      else await option.click();
      await expect
        .poll(() => posts)
        .toEqual([
          {
            posted_at,
            html_revision: "one",
            message: 'Re "Plan": Go ahead\nAoE form v1: {"revision":"one","fields":{"plan":" A ✓ ","B":false}}',
          },
        ]);
      expect(reviews[1]).toContain("Go ahead");
      expect(reviews[1]).toContain('plan = " A ✓ "');
    });
    test("review opted-in HTML values with the reply to the original owner", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      const posted_at = "2026-12-10T18:00:00Z";
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 7,
        global_score: 5,
        posted_at,
        state: "answer",
        score: 5,
        line: "Plan",
        html_revision: "one",
      };
      const posts: unknown[] = [];
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await page.route("**/for-you/html/one", (r) =>
        r.fulfill({
          contentType: "text/plain",
          body: '<style>body{min-height:1100px}</style><input type="checkbox" name="B" checked data-aoe-reply><textarea name="changes" data-aoe-reply></textarea><input type="number" step="any" name="B point" data-aoe-reply><input name="other" value="private"><textarea readonly>omit</textarea>',
        }),
      );
      await page.route("**/for-you/answer", (r) => {
        posts.push([new URL(r.request().url()).pathname, r.request().postDataJSON()]);
        return r.fulfill({ json: { sent: true } });
      });
      async function open() {
        await page.goto("/");
        if (phone) await openMobileSidebar(page);
        await clickSidebarSession(page, "pinch-test");
        if (phone)
          await page
            .getByRole("navigation", { name: "Workspace views" })
            .getByRole("button", { name: /For you/ })
            .click();
      }
      await open();
      const card = page.getByTestId("for-you-item").filter({ hasText: "Plan" });
      const doc = card.frameLocator("iframe").frameLocator("iframe");
      const viewer = card.locator("iframe");
      await expect.poll(() => viewer.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(1100);
      await expect(card.getByRole("button", { name: "Show all" })).toHaveCount(0);
      await doc.locator('[name="B"]').uncheck();
      await doc.locator('[name="changes"]').fill(" A\nB ✓ ");
      await doc.locator('[name="B point"]').fill("12.50");
      const box = card.getByRole("textbox", { name: "Answer" });
      await box.fill("My reply");
      if (phone) {
        const nav = page.getByRole("navigation", { name: "Workspace views" });
        await nav.getByRole("button", { name: "Chat" }).click();
        await expect(card).toBeHidden();
        await nav.getByRole("button", { name: /For you/ }).click();
        await expect(box).toHaveValue("My reply");
        await expect(doc.locator('[name="B"]')).not.toBeChecked();
        await expect(doc.locator('[name="changes"]')).toHaveValue(" A\nB ✓ ");
        expect(posts).toHaveLength(0);
      }
      await open();
      await expect(box).toHaveValue("My reply");
      await expect(card.getByText("Unsent changes")).toBeVisible();
      await expect(doc.locator('[name="B"]')).not.toBeChecked();
      await expect(doc.locator('[name="changes"]')).toHaveValue(" A\nB ✓ ");
      await expect(doc.locator('[name="B point"]')).toHaveValue("12.50");
      expect(posts).toHaveLength(0);
      const send = card.getByRole("button", { name: "Send", exact: true });
      const reviews: string[] = [];
      page.on("dialog", async (d) => {
        reviews.push(d.message());
        if (reviews.length === 1) await d.dismiss();
        else await d.accept();
      });
      await page.evaluate(() => window.postMessage({ fields: { B: true } }, "*"));
      await doc.locator('[name="changes"]').fill("é".repeat(1025));
      await send.click();
      await expect(card).toContainText("Nothing sent.");
      expect([reviews.length, posts.length]).toEqual([0, 0]);
      await doc.locator('[name="changes"]').fill(" A\nB ✓ ");
      await send.click();
      await expect.poll(() => [reviews.length, posts.length]).toEqual([1, 0]);
      await expect(box).toHaveValue("My reply");
      await send.click();
      const line =
        "AoE form v1: " +
        JSON.stringify({ revision: "one", fields: { B: false, changes: " A\nB ✓ ", "B point": "12.50" } });
      await expect
        .poll(() => posts)
        .toEqual([
          [
            "/api/sessions/pinch-test/for-you/answer",
            { posted_at, html_revision: "one", message: 'Re "Plan": My reply\n' + line },
          ],
        ]);
      await expect
        .poll(() => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("aoe.formDraft.v1."))))
        .toEqual([]);
      expect(reviews[1]).toContain("12.50");
      expect(reviews[1]).not.toContain("private");
    });
    test("a queued reply refreshes automatically and rechecks after reload", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      const posted = "2026-12-10T18:00:00Z";
      const digest = "a".repeat(64);
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 39,
        global_score: 5,
        posted_at: posted,
        state: "answer",
        score: 5,
        line: "Reply here",
        body: null,
      };
      let sends = 0;
      const checks: string[] = [];
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: sends ? [] : [item] } }));
      await page.route("**/for-you/answer", (r) => {
        sends++;
        return r.fulfill({ json: { sent: true, stage: "queued", digest } });
      });
      await page.route("**/for-you/receipt/**", (r) => {
        checks.push(r.request().method() + " " + decodeURIComponent(new URL(r.request().url()).pathname));
        return r.fulfill(
          checks.length === 1 ? { status: 503, json: { error: "offline" } } : { json: { stage: "received" } },
        );
      });
      async function open() {
        await page.goto("/");
        if (phone) await openMobileSidebar(page);
        await clickSidebarSession(page, "pinch-test");
        if (phone)
          await page
            .getByRole("navigation", { name: "Workspace views" })
            .getByRole("button", { name: /For you/ })
            .click();
      }
      await open();
      const pane = page.getByTestId("for-you");
      const box = pane.getByLabel("Answer", { exact: true });
      await box.fill("One reply");
      // On a phone Enter is a new line.
      if (phone) await pane.getByRole("button", { name: "Send", exact: true }).tap();
      else await box.press("Enter");
      const marker = pane.getByRole("button", { name: /^Sent messages/ });
      await expect(marker).toHaveAccessibleName("Sent messages: 1 on its way");
      await expect(pane.getByTestId("for-you-sent")).toHaveCount(0);
      await expect(marker).toHaveAccessibleName("Sent messages: 1 not confirmed");
      await open();
      await expect(marker).toHaveAccessibleName("Sent messages: none on its way");
      await marker.click();
      const row = pane.getByTestId("for-you-sent");
      await expect(row).toContainText("Delivered");
      await expect(row).toContainText("One reply");
      await expect(row).toBeInViewport({ ratio: 1 });
      await marker.click();
      await expect(row).toHaveCount(0);
      expect(sends).toBe(1);
      expect(checks).toEqual(Array(2).fill(`GET /api/sessions/pinch-test/for-you/receipt/${posted}/${digest}`));
    });
    test("a document in its own window has no more rights than in its card", async ({ page, context }) => {
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 8,
        global_score: 5,
        posted_at: "2026-12-10T18:00:00Z",
        state: "answer",
        score: 5,
        line: "Compare plans",
        html_revision: "one",
      };
      // What a page an agent wrote could try. Each line says what it got.
      const body =
        `<ul id="got"></ul><input name="B" data-aoe-reply><script>
        const say = (k, v) => { const li = document.createElement("li"); li.textContent = k + "=" + v; got.append(li); };
        const tries = {
          origin: () => self.origin, cookie: () => document.cookie, storage: () => localStorage.length,
          dashboard: () => top.document.title, opener: () => String(top.opener), popup: () => String(open("/")),
        };
        for (const k in tries) try { say(k, tries[k]()); } catch { say(k, "refused"); }
        fetch("/api/sessions").then(() => say("fetch", "answered"), () => say("fetch", "refused"));
        try { top.location = "/stolen"; } catch {}
      </scr` + `ipt>`;
      const got = async (doc: import("@playwright/test").FrameLocator) => {
        await expect(doc.locator("#got li")).toHaveCount(7);
        return (await doc.locator("#got li").allTextContents()).sort();
      };
      await context.route("**/api/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await context.route("**/for-you/html/one", (r) => r.fulfill({ contentType: "text/plain", body }));
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      await page.goto("/session/pinch-test");
      if (phone)
        await page
          .getByRole("navigation", { name: "Workspace views" })
          .getByRole("button", { name: /For you/ })
          .click();
      const card = page.getByTestId("for-you-item");
      const inCard = await got(card.frameLocator("iframe").frameLocator("iframe"));
      const opened = context.waitForEvent("page");
      await card.getByRole("link", { name: "Open in its own window" }).click();
      const own = await opened;
      await mockTerminalApis(own);
      await own.route("**/api/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await own.reload();
      await expect(own).toHaveURL(/\/for-you\/pinch-test\/one(\?|$)/);
      await expect(own.getByRole("heading", { name: "Compare plans" })).toBeVisible();
      await expect(own).toHaveTitle("Compare plans");
      await expect(own.getByText("Answer on the card.")).toBeVisible();
      const alone = await got(own.frameLocator("iframe").frameLocator("iframe"));
      expect(alone).toEqual(inCard);
      expect(context.pages().map((p) => new URL(p.url()).pathname)).toEqual([
        "/session/pinch-test",
        "/for-you/pinch-test/one",
      ]);
      expect(alone).toContain("origin=null");
      expect(
        alone.filter((l) => /^(cookie|storage|dashboard|fetch)=/.test(l)).every((l) => l.endsWith("=refused")),
      ).toBe(true);
      await expect(own).toHaveURL(/\/for-you\/pinch-test\/one(\?|$)/);
    });
    test("clicks reach the dashboard after a full screen preview closes", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 7,
        global_score: 5,
        posted_at: "2026-12-10T18:00:00Z",
        state: "info",
        score: 5,
        line: "Compare",
        body: "Plain fallback",
        html_revision: "one",
      };
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await page.route("**/for-you/html/*", (r) =>
        r.fulfill({ contentType: "text/plain", body: "<button>doc</button>" }),
      );
      await page.goto("/");
      if (phone) await openMobileSidebar(page);
      await clickSidebarSession(page, "pinch-test");
      if (phone)
        await page
          .getByRole("navigation", { name: "Workspace views" })
          .getByRole("button", { name: /For you/ })
          .click();
      const card = page.getByTestId("for-you-item").filter({ hasText: "Compare" });
      const maximize = card.getByRole("button", { name: "Maximize preview" });
      await expect(card.frameLocator("iframe").frameLocator("iframe").getByRole("button")).toHaveText("doc");
      await maximize.click();
      await expect(card.getByRole("button", { name: "Restore preview" })).toBeVisible();
      // A close request the page may not cancel (the phone's Back gesture
      // without fresh activation) closes the dialog with no cancel event.
      await card.locator("dialog").evaluate((d: HTMLDialogElement) => d.close());
      await expect(maximize).toBeVisible();
      const inlineHeight = await card.locator("iframe").evaluate((el) => el.getBoundingClientRect().height);
      expect(inlineHeight).toBeLessThan(200);
      const global = page.getByRole("group", { name: "For you lanes" }).getByRole("button", { name: /Global/ });
      await global.click({ timeout: 3000 });
      await expect(global).toHaveAttribute("aria-pressed", "true");
      await maximize.click();
      await card.getByRole("button", { name: "Restore preview" }).click();
      await expect
        .poll(() => card.locator("iframe").evaluate((el) => el.getBoundingClientRect().height))
        .toBe(inlineHeight);
    });
    test("interactive HTML stays isolated and replacing it keeps the reply", async ({ page }) => {
      await mockTerminalApis(page, {
        sessionFields: { for_you: 1 },
        extraSessions: [{ id: "remote", title: "Other owner" }],
      });
      const item = {
        session_id: "pinch-test",
        session_title: "Origin",
        n: 7,
        global_score: 5,
        posted_at: "2026-12-10T18:00:00Z",
        state: "info",
        score: 5,
        line: "Compare",
        body: "Plain fallback",
        html_revision: "one",
      };
      const other = {
        ...item,
        session_id: "remote",
        session_title: "Other owner",
        global_score: 9,
        line: "Remote",
        html_revision: null,
        state: "answer",
      };
      let answer = "";
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: [other, item] } }));
      await page.route("**/for-you/answer", (r) => {
        answer = new URL(r.request().url()).pathname + " " + r.request().postDataJSON().message;
        return r.fulfill({ json: { sent: true } });
      });
      const leaks: string[] = [];
      await page.route("**/blocked", (r) => {
        leaks.push(r.request().url());
        return r.abort();
      });
      await page.route("**/for-you/html/*", (r) =>
        r.fulfill(
          item.html_revision === "missing"
            ? { status: 404 }
            : {
                contentType: "text/plain",
                body: `<style>button{color:rgb(1,2,3)}</style><button onclick="this.textContent='clicked'">${item.html_revision}</button>
      <canvas></canvas><svg></svg><img src="/blocked"><script>
      fetch('/blocked').catch(()=>{});
      try{top.location.href='/blocked'}catch{}
      </script>`,
              },
        ),
      );
      await page.goto("/");
      if (phone) await openMobileSidebar(page);
      await clickSidebarSession(page, "pinch-test");
      if (phone)
        await page
          .getByRole("navigation", { name: "Workspace views" })
          .getByRole("button", { name: /For you/ })
          .click();
      const card = page.getByTestId("for-you-item").filter({ hasText: "Compare" });
      await expect(card).toContainText("Plain fallback");
      const lanes = page.getByRole("group", { name: "For you lanes" });
      await expect(lanes.getByRole("button", { name: /This session/ })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByTestId("for-you-item").filter({ hasText: "Remote" })).toBeHidden();
      await lanes.getByRole("button", { name: /Global/ }).click();
      await expect(page.getByTestId("for-you-item").filter({ hasText: "Remote" })).toBeVisible();
      await page.getByRole("button", { name: "All open" }).click();
      const box = card.getByRole("textbox");
      await box.fill("Saved reply");
      const frame = card.frameLocator("iframe").frameLocator("iframe");
      const button = frame.getByRole("button");
      await expect(button).toHaveText("one");
      await expect(button).toHaveCSS("color", "rgb(1, 2, 3)");
      expect(
        await button.evaluate(() => {
          const denied = [];
          for (const check of [
            () => top!.document,
            () => parent.document,
            () => localStorage.length,
            () => document.cookie,
          ]) {
            try {
              check();
            } catch {
              denied.push(true);
            }
          }
          return [denied.length, !!document.querySelector("canvas")?.getContext("2d"), !!document.querySelector("svg")];
        }),
      ).toEqual([4, true, true]);
      const maximize = card.getByRole("button", { name: "Maximize preview" });
      const restore = card.getByRole("button", { name: "Restore preview" });
      const preview = card.locator("iframe");
      await maximize.scrollIntoViewIfNeeded();
      const inline = await preview.boundingBox();
      if (phone) await maximize.tap();
      else await maximize.press("Enter");
      await expect(restore).toBeFocused();
      const bounds = await preview.boundingBox();
      expect(bounds!.width).toBe(page.viewportSize()!.width);
      expect(bounds!.height).toBeGreaterThan(page.viewportSize()!.height - 60);
      const zoomIn = card.getByRole("button", { name: "Zoom in" });
      if (phone) await zoomIn.tap();
      else await zoomIn.press("Enter");
      const reset = card.getByRole("button", { name: "Reset zoom" });
      await expect(reset).toHaveText("125%");
      expect((await preview.boundingBox())!.width).toBeCloseTo(bounds!.width * 1.25);
      expect(
        await preview.evaluate((el) => {
          const pane = el.parentElement!;
          pane.scrollLeft = pane.scrollWidth;
          const distance = pane.scrollLeft;
          pane.scrollLeft = 0;
          return distance;
        }),
      ).toBeGreaterThan(0);
      // Chrome can report coordinates inside an isolated frame before its outer transform.
      // Click the rendered button inside the borderless document using viewport coordinates.
      const target = await button.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      const enlarged = (await preview.boundingBox())!;
      const x = enlarged.x + target.x * 1.25;
      const y = enlarged.y + (target.y + (await preview.evaluate((el) => el.clientTop))) * 1.25;
      if (phone) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect(button).toHaveText("clicked");
      if (phone) await restore.tap();
      else await page.keyboard.press("Escape");
      await expect(maximize).toBeFocused();
      expect(await preview.boundingBox()).toEqual(inline);
      await expect(button).toHaveText("clicked");
      await expect(box).toHaveValue("Saved reply");
      await page.getByText("This session", { exact: true }).click();
      await expect(button).toHaveText("clicked");
      await expect(box).toHaveValue("Saved reply");
      await maximize.click();
      await expect(button).toHaveText("clicked");
      await expect(reset).toHaveText("100%");
      await card.getByRole("button", { name: "Zoom out" }).click();
      await expect(reset).toHaveText("75%");
      const reduced = await preview.evaluate((el) => el.getBoundingClientRect().width / el.offsetWidth);
      expect(reduced).toBeCloseTo(0.75, 2);
      expect((await preview.boundingBox())!.width).toBeCloseTo(bounds!.width, 1);
      await reset.click();
      await expect(reset).toHaveText("100%");
      await expect(button).toHaveText("clicked");
      await page.evaluate(() => window.postMessage("restore-preview", "*"));
      await expect(restore).toBeVisible();
      if (phone) await restore.click();
      else await restore.press("Escape");
      await expect(maximize).toBeFocused();
      await expect(card.getByRole("button", { name: "Seen" })).toBeVisible();
      expect(answer).toBe("");
      await page.getByText("Global", { exact: true }).click();
      await page.getByTestId("for-you").getByRole("link", { name: "Other owner" }).click();
      await expect(page).toHaveURL(/session\/remote/);
      await expect(button).toHaveText("clicked");
      await expect(box).toHaveValue("Saved reply");
      // Folded to a row, the card keeps its document and draft.
      await page.getByText("Global", { exact: true }).click();
      await page.getByRole("button", { name: "All open" }).click();
      await expect(card.locator("iframe")).toBeHidden();
      await card.getByRole("button").first().click();
      await expect(button).toHaveText("clicked");
      await expect(box).toHaveValue("Saved reply");
      const saved = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.startsWith("aoe.forYouDraft."));
        return key ? JSON.parse(localStorage.getItem(key)!) : null;
      });
      expect(saved.text).toBe("Saved reply");
      expect(JSON.stringify(saved)).not.toContain("<canvas");
      await button.evaluate(() => {
        location.href = "/blocked";
      });
      item.html_revision = "two";
      await expect(button).toHaveText("two", { timeout: 8000 });
      await expect(box).toHaveValue("Saved reply");
      item.html_revision = "missing";
      await expect(card.locator("iframe")).toHaveCount(0, { timeout: 8000 });
      await expect(card).toContainText("Plain fallback");
      if (phone) await card.getByRole("button", { name: "Send", exact: true }).tap();
      else await box.press("Enter");
      await expect.poll(() => answer).toBe('/api/sessions/pinch-test/for-you/answer Re "Compare": Saved reply');
      expect(leaks).toEqual([]);
    });
  });
