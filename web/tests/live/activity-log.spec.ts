import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../helpers/liveTest";
import { appDirFor, resolveAoeBinary, seedSessionViaAoeAdd } from "../helpers/aoeServe";
import { clickSidebarSession } from "../helpers/sidebar";

test("the open session and session states land in the activity log", async ({ spawnServe, page }) => {
  let file = "";
  const serve = await spawnServe({
    seedFn: async (seed) => {
      await seedSessionViaAoeAdd({ title: "Activity-one" })(seed);
      file = join(appDirFor(seed.home, seed.xdg, resolveAoeBinary()), "activity-log.jsonl");
    },
  });
  const rows = () =>
    (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []).map((line) => JSON.parse(line));
  await expect.poll(() => rows().some((r) => r.kind === "alive" && r.start)).toBe(true);
  await page.goto(serve.baseUrl);
  await clickSidebarSession(page, "Activity-one");
  await expect(page).toHaveURL(/\/session\/[0-9a-f]{16}/);
  const id = page.url().match(/session\/([0-9a-f]{16})/)![1];
  await expect.poll(() => rows().some((r) => r.kind === "view" && r.session === id && r.active)).toBe(true);
  expect(rows().some((r) => r.kind === "session" && r.id === id && r.title === "Activity-one")).toBe(true);
});
