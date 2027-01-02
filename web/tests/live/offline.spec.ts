// The dashboard without a connection (docs/guides/web/dashboard.md, "Without a connection"). The daemon is really
// gone here: the page, its lists and the terminal come from the device, and a message written meanwhile arrives
// exactly once after the daemon is back, page reloads in between included.
import { devices, type Page } from "@playwright/test";
import { join } from "node:path";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { test, expect } from "../helpers/liveTest";
import { listSessions, resolveAoeBinary, spawnAoeServe } from "../helpers/aoeServe";

/** An agent that shows 300 lines and an empty input box, and writes down every line it is given. */
const AGENT = (got: string) => `#!/bin/bash
for i in $(seq 1 300); do echo "history $i"; done
box() { printf '%s\\n\\xe2\\x9d\\xaf ' "--------------------------------"; }
box
while IFS= read -r line; do printf '%s\\n' "$line" >> ${JSON.stringify(got)}; echo "got: $line"; box; done
`;

const shown = (page: Page) => page.locator("[data-live-terminal]").first();

for (const form of ["desktop", "phone"] as const) {
  test(`opens, scrolls and takes messages without a connection (${form})`, async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    let got = "";
    const serve = await spawnAoeServe({
      authMode: "none",
      workerIndex: testInfo.workerIndex,
      parallelIndex: testInfo.parallelIndex,
      seedFn: (e) => {
        got = join(e.home, "got.txt");
        spawnSync(resolveAoeBinary(), ["hooks", "approve"], { env: e.env });
        const tool = join(e.shimBin, "listening-agent");
        writeFileSync(tool, AGENT(got));
        chmodSync(tool, 0o755);
        const project = join(e.home, "project");
        mkdirSync(project, { recursive: true });
        spawnSync("git", ["init", "-q"], { cwd: project });
        const added = spawnSync(
          resolveAoeBinary(),
          ["add", project, "-t", "Assistant", "-c", "claude", "--cmd-override", tool],
          { env: e.env },
        );
        if (added.status !== 0) throw new Error(String(added.stderr));
      },
    });
    const received = () => (existsSync(got) ? readFileSync(got, "utf8").trim().split("\n") : []);
    const { defaultBrowserType: _browser, ...pixel } = devices["Pixel 7"];
    const context = await browser.newContext(form === "phone" ? pixel : { viewport: { width: 1280, height: 800 } });
    try {
      const page = await context.newPage();
      const [session] = await listSessions(serve.baseUrl);
      const url = `${serve.baseUrl}/session/${session!.id}`;
      const openTerminal = async () => {
        if (form === "phone") await page.getByRole("button", { name: "Terminal", exact: true }).tap();
      };
      await page.goto(url);
      await openTerminal();
      await expect(shown(page)).toContainText("history 300", { timeout: 30_000 });
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await expect
        .poll(() => page.evaluate(async () => (await (await caches.open("aoe-page-v1")).keys()).length))
        .toBeGreaterThan(3);
      // Leaving the page writes the terminal to the device.
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              new Promise<number>((resolve) => {
                const open = indexedDB.open("aoe-last-known");
                open.onsuccess = () => {
                  const count = open.result.transaction("kept").objectStore("kept").count();
                  count.onsuccess = () => resolve(count.result);
                };
              }),
          ),
        )
        .toBeGreaterThan(2);

      await serve.cut();
      await page.goto(url);
      await openTerminal();
      await expect(page.getByText("Last seen, not live")).toBeVisible({ timeout: 15_000 });
      await expect(shown(page)).toContainText("history 300");
      const scroller = shown(page).locator("> div").first();
      await scroller.evaluate((el) => (el.scrollTop = 0));
      await expect(shown(page).getByText("history 200", { exact: true })).toBeAttached();

      for (const text of ["one", "two"]) {
        await page.getByText("Write a message, it goes out with the next connection").click();
        await page.getByLabel("Message", { exact: true }).fill(text);
        await page.getByRole("button", { name: "Send", exact: true }).click();
      }
      await expect(page.getByText(/^Waiting/).first()).toBeVisible();
      await page.reload();
      await openTerminal();
      await expect(page.getByText(/^Waiting/)).toHaveCount(2);

      await serve.restart();
      await expect.poll(received, { timeout: 60_000 }).toEqual(["one", "two"]);
      await expect(page.getByText(/^Waiting/)).toHaveCount(0);
      await page.reload();
      await openTerminal();
      await expect(shown(page)).toContainText("got: two", { timeout: 30_000 });
      await page.waitForTimeout(5_000);
      expect(received()).toEqual(["one", "two"]);
    } finally {
      await context.close();
      await serve.stop();
    }
  });
}
