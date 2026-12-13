import { test, expect } from "./helpers/mockedTest";
import { mockTerminalApis } from "./helpers/terminal-mocks";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";

for (const phone of [false, true])
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({ viewport: { width: phone ? 390 : 1440, height: 844 }, hasTouch: phone, isMobile: phone });
    test("interactive HTML stays isolated and replacing it keeps the reply", async ({ page }) => {
      await mockTerminalApis(page, { sessionFields: { for_you: 1 } });
      const item = {
        posted_at: "2026-12-10T18:00:00Z",
        state: "info",
        score: 5,
        line: "Compare",
        body: "Plain fallback",
        html_revision: "one",
      };
      let answer = "";
      await page.route("**/for-you", (r) => r.fulfill({ json: { items: [item] } }));
      await page.route("**/for-you/answer", (r) => {
        answer = r.request().postDataJSON().message;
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
      if (phone) await page.getByTestId("show-for-you").click();
      const card = page.getByTestId("for-you-item");
      await expect(card).toContainText("Plain fallback");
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
      if (phone) await button.tap();
      else await button.click();
      await card.getByRole("button", { name: /Interactive Hide/ }).click();
      await expect(card.locator("iframe")).toBeHidden();
      await card.getByRole("button", { name: /Interactive Show/ }).click();
      await expect(button).toHaveText("clicked");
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
      await box.press("Enter");
      await expect.poll(() => answer).toBe('Re "Compare": Saved reply');
      expect(leaks).toEqual([]);
    });
  });
