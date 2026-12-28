// A card's document in its own window, behind the passphrase wall of a server that faces a proxy.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../helpers/liveTest";
import { resolveAoeBinary, seedSessionViaAoeAdd } from "../helpers/aoeServe";
import { clickSidebarSession } from "../helpers/sidebar";

test("a signed-in window shows the card's document, a signed-out browser gets the sign-in", async ({
  spawnServe,
  page,
  browser,
}) => {
  const serve = await spawnServe({
    authMode: "passphrase",
    // Without a proxy in front, a caller on the same host skips the wall and this test could not fail.
    extraArgs: ["--behind-proxy", "--allowed-host", "127.0.0.1"],
    seedFn: async (seed) => {
      seedSessionViaAoeAdd({ title: "document-owner" })(seed);
      const file = join(seed.home, "card.html");
      writeFileSync(file, "<h2>The whole plan</h2>");
      const card = ["session", "for-you", "--session", "document-owner", "add", "5", "--state", "info"];
      const added = spawnSync(resolveAoeBinary(), [...card, "--html-file", file, "Read the plan"], { env: seed.env });
      if (added.status !== 0) throw new Error(`for-you add failed: ${added.stderr}`);
    },
  });

  await page.goto(serve.baseUrl);
  await page.locator("input#passphrase").fill(serve.passphrase!);
  await page.locator("button[type=submit]").click();
  await clickSidebarSession(page, "document-owner");
  const opened = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Open in its own window" }).click();
  const own = await opened;
  const plan = own.frameLocator("iframe").frameLocator("iframe").getByRole("heading", { name: "The whole plan" });
  await expect(plan).toBeVisible({ timeout: 15_000 });
  await expect(own.getByRole("heading", { name: "Read the plan" })).toBeVisible();
  expect(new URL(own.url()).pathname).toMatch(/^\/for-you\/[^/]+\/[^/]+$/);

  const stranger = await browser.newContext();
  const outside = await stranger.newPage();
  await outside.goto(own.url());
  await expect(outside.locator("input#passphrase")).toBeVisible();
  await expect(outside.locator("iframe")).toHaveCount(0);
  await stranger.close();
});
