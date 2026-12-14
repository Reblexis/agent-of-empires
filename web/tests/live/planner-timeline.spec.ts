import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../helpers/liveTest";
import { appDirFor, resolveAoeBinary, seedSessionViaAoeAdd, waitForSessions } from "../helpers/aoeServe";
import { clickSidebarSession } from "../helpers/sidebar";

const token = "synthetic-read-credential";
test("planner is authenticated, read-only, redacted and fails closed", async ({ spawnServe, page }, info) => {
  const requests: string[] = [];
  let mode = "ok";
  const upstream = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    expect(req.headers.authorization).toBe(`Bearer ${token}`);
    res.setHeader("Content-Type", "application/json");
    if (mode === "denied") {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: token }));
      return;
    }
    if (mode === "timeout") return;
    if (mode === "disconnect") {
      req.socket.destroy();
      return;
    }
    const query = new URL(req.url!, "http://localhost").searchParams;
    if (mode === "projection") {
      const row = { id: "shared", number: 4, title: "Shared instance", status: "open", startDate: null, dueDate: null };
      res.end(
        JSON.stringify(
          query.has("usage")
            ? { timeZone: "UTC" }
            : { tasks: [row, { ...row, id: "done", status: "done" }, { ...row, id: "template", isTemplate: true }] },
        ),
      );
      return;
    }
    if (mode.startsWith("truncated")) {
      const status = mode.split(":")[1];
      res.end(
        JSON.stringify(
          query.has("usage")
            ? { timeZone: "UTC" }
            : {
                tasks:
                  query.get("status") === status
                    ? Array.from({ length: 500 }, (_, i) => ({
                        id: `row-${i}`,
                        number: i + 1,
                        title: "Synthetic row",
                        status: "open",
                      }))
                    : [],
              },
        ),
      );
      return;
    }
    if (mode.startsWith("invalid:")) {
      const field = mode.split(":")[1];
      const invalid = {
        id: "",
        number: 0,
        title: "x".repeat(801),
        status: "unknown",
        priority: -1,
        progress: 101,
        ownMinutes: -1,
      };
      const row = {
        id: "a",
        number: 1,
        title: "Synthetic",
        status: "open",
        [field]: invalid[field as keyof typeof invalid],
      };
      res.end(
        JSON.stringify(
          query.has("usage") ? { timeZone: field === "timeZone" ? "x".repeat(101) : "UTC" } : { tasks: [row] },
        ),
      );
      return;
    }
    if (mode === "redirect") {
      res.statusCode = 302;
      res.setHeader("Location", "/followed");
      res.end();
      return;
    }
    if (mode === "malformed") {
      res.end("invalid JSON");
      return;
    }
    if (mode === "schema") {
      res.end("{}");
      return;
    }
    if (mode === "oversized") {
      res.end(" ".repeat(2 * 1024 * 1024 + 1));
      return;
    }
    const q = new URL(req.url!, "http://localhost").searchParams;
    res.end(
      JSON.stringify(
        q.has("usage")
          ? { timeZone: "America/Los_Angeles", secret: token }
          : {
              count: q.get("status") === "open" ? 1 : 0,
              tasks:
                q.get("status") === "open"
                  ? [
                      {
                        id: "synthetic",
                        number: 42,
                        title: "Synthetic appointment",
                        startDate: "2026-10-26T14:00",
                        dueDate: "2026-10-26T15:00",
                        status: "open",
                        priority: 5,
                        description:
                          "Done when: the appointment is kept.\n\nSession 8c923571, owner aoe 57871537aaaaaaaa, thread 9017fbdf-5ce5-48dc-9c04-aabbccddeeff.",
                        progress: 20,
                        expectedMinutes: 60,
                        ownMinutes: 35,
                        arbitrarySecret: token,
                      },
                    ]
                  : [],
            },
      ),
    );
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  try {
    const serve = await spawnServe({
      authMode: "token",
      readOnly: true,
      seedFn: (seed) => {
        seedSessionViaAoeAdd({ title: "Planner-synthetic" })(seed);
        const { home, env } = seed;
        const file = join(home, "planner-read-token");
        writeFileSync(file, token, { mode: 0o600 });
        Object.assign(env, { AOE_PLANNER_URL: `http://127.0.0.1:${port}/tasks`, AOE_PLANNER_READ_TOKEN_FILE: file });
      },
    });
    const url = `${serve.baseUrl}/api/planner/timeline`;
    expect((await fetch(url)).status).toBe(401);
    const headers = { Authorization: `Bearer ${serve.authToken}` };
    const response = await fetch(`${url}?token=never-forward&url=http://evil.invalid`, { headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).not.toContain(token);
    expect(JSON.parse(body)).toMatchObject({
      timeZone: "America/Los_Angeles",
      truncated: false,
      tasks: [
        {
          id: "synthetic",
          title: "Synthetic appointment",
          progress: 20,
          expectedMinutes: 60,
          ownMinutes: 35,
          sessionRefs: ["8c923571", "57871537aaaaaaaa"],
          doneWhen: "the appointment is kept.",
        },
      ],
    });
    for (const method of ["POST", "PATCH", "DELETE", "PUT"])
      expect((await fetch(url, { method, headers })).status).toBe(405);
    expect(requests.sort()).toEqual(
      [
        "GET /tasks?limit=500",
        "GET /tasks?limit=500&status=missed",
        "GET /tasks?limit=500&status=open",
        "GET /tasks?usage=1",
      ].sort(),
    );
    for (const failureMode of [
      "denied",
      "redirect",
      "malformed",
      "schema",
      "oversized",
      "disconnect",
      "timeout",
      "invalid:id",
      "invalid:number",
      "invalid:title",
      "invalid:status",
      "invalid:priority",
      "invalid:progress",
      "invalid:ownMinutes",
      "invalid:timeZone",
    ]) {
      mode = failureMode;
      const failure = await fetch(url, { headers });
      expect(failure.status, failureMode).toBe(502);
      expect(await failure.text()).not.toContain(token);
    }
    expect(requests.some((request) => request.includes("/followed"))).toBe(false);
    mode = "projection";
    expect((await (await fetch(url, { headers })).json()).tasks.map((task: { id: string }) => task.id)).toEqual([
      "shared",
    ]);
    for (const status of ["open", "missed"]) {
      mode = `truncated:${status}`;
      expect((await (await fetch(url, { headers })).json()).truncated).toBe(true);
    }
    mode = "ok";
    await page.clock.install({ time: new Date("2026-10-26T20:30:00Z") });
    await page.goto(`${serve.baseUrl}/?token=${serve.authToken}`);
    await clickSidebarSession(page, "Planner-synthetic");
    await page.getByTestId("pane-tab-timeline").click();
    await expect(page.getByTestId("planner-timeline").getByText(/Synthetic appointment/)).toBeVisible();
    await expect(page.getByTestId("timeline-now")).toContainText("13:30");
    await expect(page.getByText("America/Los_Angeles", { exact: true })).toBeVisible();
    await page
      .locator('[data-pane-dock="right"]')
      .filter({ has: page.getByTestId("planner-timeline") })
      .screenshot({ path: info.outputPath("timeline-desktop.png") });
    mode = "denied";
    await page.clock.fastForward(60_000);
    await expect(page.getByText(/Stale, updated/)).toBeVisible();
    await expect(page.getByTestId("planner-timeline").getByText(/Synthetic appointment/)).toBeVisible();
    mode = "ok";
    await page.clock.fastForward(60_000);
    await expect(page.getByText(/Stale, updated/)).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click();
    await page.clock.runFor(400);
    await page.getByRole("button", { name: "Toggle panels", exact: true }).click();
    await page.clock.runFor(400);
    await page.getByTestId("mobile-right-panel-pick-timeline").click();
    await page.clock.runFor(400);
    await expect(page.getByTestId("mobile-right-panel-picker")).not.toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByTestId("planner-timeline").getByText(/Synthetic appointment/)).toBeVisible();
    await page.screenshot({ path: info.outputPath("timeline-mobile.png") });
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("timeline tab survives navigation, reload and mobile with an honest unavailable state", async ({
  page,
  spawnServe,
}) => {
  const serve = await spawnServe({
    seedFn: async (env) => {
      await seedSessionViaAoeAdd({ title: "Timeline-one" })(env);
      await seedSessionViaAoeAdd({ title: "Timeline-two" })(env);
    },
  });
  await page.goto(serve.baseUrl);
  await clickSidebarSession(page, "Timeline-one");
  const tab = page.getByTestId("pane-tab-timeline");
  await tab.click();
  await expect(page.getByText("Timeline unavailable", { exact: true })).toBeVisible();
  await clickSidebarSession(page, "Timeline-two");
  await expect(tab).toBeVisible();
  await clickSidebarSession(page, "Timeline-one");
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Close timeline", exact: true }).click();
  await page.reload();
  await expect(tab).toHaveCount(0);
  await page.getByRole("button", { name: "Toggle timeline pane", exact: true }).click();
  await expect(tab).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "Workspace views" })
    .getByRole("button", { name: "Timeline", exact: true })
    .click();
  await expect(page.getByText("Timeline unavailable", { exact: true })).toBeVisible();
});

test("planner configuration and credentials fail closed before any outbound read", async ({ spawnServe }) => {
  let outbound = 0;
  const upstream = createServer((req, res) => {
    outbound++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.url?.includes("usage") ? { timeZone: "UTC" } : { tasks: [] }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const port = (upstream.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/tasks`;
  try {
    const serve = await spawnServe({
      seedFn: ({ home, env }) => {
        const file = join(home, "planner-token");
        writeFileSync(file, "synthetic", { mode: 0o600 });
        Object.assign(env, { AOE_PLANNER_URL: "", AOE_PLANNER_READ_TOKEN_FILE: file });
      },
    });
    const response = await fetch(`${serve.baseUrl}/api/planner/timeline`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "planner_not_configured" });
    for (const endpoint of [
      "http://example.invalid/tasks",
      `http://user@127.0.0.1:${port}/tasks`,
      `${base}?token=synthetic`,
      `${base}#fragment`,
      "not-a-url",
    ]) {
      const fixture = await spawnServe({
        seedFn: ({ home, env }) => {
          const file = join(home, "planner-token");
          writeFileSync(file, "synthetic", { mode: 0o600 });
          Object.assign(env, { AOE_PLANNER_URL: endpoint, AOE_PLANNER_READ_TOKEN_FILE: file });
        },
      });
      const result = await fetch(`${fixture.baseUrl}/api/planner/timeline`);
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ error: "planner_unavailable" });
      await fixture.stop();
    }
    for (const contents of [null, "", "synthetic\nsecond-line"]) {
      const fixture = await spawnServe({
        seedFn: ({ home, env }) => {
          const file = join(home, "planner-token");
          if (contents !== null) writeFileSync(file, contents, { mode: 0o600 });
          Object.assign(env, { AOE_PLANNER_URL: base, AOE_PLANNER_READ_TOKEN_FILE: file });
        },
      });
      const result = await fetch(`${fixture.baseUrl}/api/planner/timeline`);
      expect(result.status).toBe(502);
      expect(await result.json()).toEqual({ error: "planner_unavailable" });
      await fixture.stop();
    }
    expect(outbound).toBe(0);
  } finally {
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("CityHall refuses the planner endpoint", async ({ spawnServe, page }) => {
  const serve = await spawnServe({
    extraArgs: ["--cityhall"],
    acp: true,
    seedFn: (env) => {
      seedSessionViaAoeAdd({ title: "CityHall-synthetic" })(env);
      const profiles = join(appDirFor(env.home, env.xdg, resolveAoeBinary()), "profiles");
      const file = readdirSync(profiles)
        .map((name) => join(profiles, name, "sessions.json"))
        .find(existsSync)!;
      const sessions = JSON.parse(readFileSync(file, "utf8"));
      sessions[0].view = "structured";
      writeFileSync(file, JSON.stringify(sessions));
    },
  });
  expect((await fetch(`${serve.baseUrl}/api/planner/timeline`)).status).toBe(403);
  expect((await fetch(`${serve.baseUrl}/api/planner/timeline?task=1`)).status).toBe(403);
  await page.goto(serve.baseUrl);
  await page.getByRole("button", { name: "All sessions", exact: true }).click();
  await clickSidebarSession(page, "CityHall-synthetic");
  await expect(page.getByTestId("pane-tab-timeline")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Toggle timeline pane", exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Toggle panels", exact: true }).click();
  await expect(page.getByTestId("mobile-right-panel-picker")).toBeVisible();
  await expect(page.getByTestId("mobile-right-panel-pick-timeline")).toHaveCount(0);
});

test("task notes survive concurrent appends, writer removal and daemon restart within one profile", async ({
  spawnServe,
}) => {
  const binary = resolveAoeBinary();
  const serve = await spawnServe({
    seedFn: (seed) => {
      seedSessionViaAoeAdd({
        title: "Writer",
        tool: "codex",
        agentScript: `#!/bin/bash
set -eu
"${binary}" session task 1
echo '<b>Draft</b>' > draft.html
"${binary}" session task-notes 1 --html-file draft.html --agent Codex --update Drafted --why Requested
exec cat
`,
      })(seed);
      seedSessionViaAoeAdd({ title: "Reader", subdir: "reader" })(seed);
      execFileSync(binary, ["session", "task", "1", "--session", "Reader"], { env: seed.env });
    },
  });
  const sessions = await waitForSessions(serve.baseUrl);
  const writer = sessions.find((s) => s.title === "Writer")!;
  const reader = sessions.find((s) => s.title === "Reader")!;
  const env = { ...serve.env, AOE_INSTANCE_ID: reader.id };
  const cli = (...args: string[]) => execFileSync(binary, args, { env, encoding: "utf8" });
  const read = () => JSON.parse(cli("session", "task-notes", "1"));
  const ensure = await fetch(serve.baseUrl + "/api/sessions/" + writer.id + "/ensure", { method: "POST" });
  expect(ensure.status).toBe(200);
  await ensure.body?.cancel();
  await expect
    .poll(() => read().entries, { timeout: 15000 })
    .toEqual([
      expect.objectContaining({ agent: "Codex", update: "Drafted", why: "Requested", at: expect.stringMatching(/Z$/) }),
    ]);
  const updates = Array.from({ length: 6 }, (_, i) => "Change " + i);
  const run = promisify(execFile);
  await Promise.all(
    updates.map((update) =>
      run(binary, ["session", "task-notes", "1", "--agent", "Codex", "--update", update, "--why", "Review"], { env }),
    ),
  );
  const saved = read();
  expect(saved.html.trim()).toBe("<b>Draft</b>");
  expect(saved.entries.map((entry: { update: string }) => entry.update).sort()).toEqual([...updates, "Drafted"]);
  cli("profile", "create", "separate");
  const other = (...args: string[]) => cli("-p", "separate", "session", "task-notes", "1", ...args);
  expect(JSON.parse(other())).toEqual({ html: "", details: "", entries: [] });
  other("--agent", "Codex", "--update", "Private", "--why", "Other profile");
  expect(JSON.parse(cli("session", "task-notes", "2"))).toEqual({ html: "", details: "", entries: [] });
  cli("remove", writer.id, "--force", "--purge");
  await serve.restart();
  expect((await waitForSessions(serve.baseUrl)).map((s) => s.id)).toEqual([reader.id]);
  expect(read()).toEqual(saved);
});

test("Task info reads a finished reference and inherits its nearest formula in read-only mode", async ({
  spawnServe,
  page,
}) => {
  const formula = { terms: [{ weight: 45, metric: "Discipline", date: "2027-03" }], divisor: 800 };
  const child = {
    number: 1,
    id: "1",
    title: "Child",
    responsible: "Codex",
    parent: 2,
    status: "open",
    description: "Review the invitation. Done when: Sent.\n\nKeep these old notes.",
  };
  const rows = [
    child,
    { number: 2, id: "2", title: "Parent", status: "done", parent: 3, utility: formula },
    { number: 3, id: "3", title: "Root", status: "done", utility: { ...formula, divisor: 1 } },
    { number: 4, id: "4", title: "Independent", status: "done", responsible: "Morgan", doneAt: "2025-05-14T21:00:00Z" },
  ];
  const individual: string[] = [];
  const upstream = createServer((req, res) => {
    const q = new URL(req.url!, "http://localhost").searchParams;
    if (q.has("id")) individual.push(q.get("id")!);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        q.has("usage")
          ? { timeZone: "UTC" }
          : q.has("id")
            ? rows[Number(q.get("id")) - 1]
            : { tasks: q.get("status") === "open" ? [child] : q.has("status") ? [] : [rows[3]] },
      ),
    );
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  try {
    const port = (upstream.address() as { port: number }).port;
    const serve = await spawnServe({
      authMode: "token",
      readOnly: true,
      seedFn: (seed) => {
        const { home, env } = seed;
        seedSessionViaAoeAdd({ title: "Task-synthetic" })(seed);
        execFileSync(resolveAoeBinary(), ["session", "task", "1", "--session", "Task-synthetic"], { env });
        const html = join(home, "notes.html");
        writeFileSync(
          html,
          `<button onclick="this.textContent='Checked'">Try preview</button>
          <a href="https://example.org/result">Work</a><a href="javascript:alert(1)">Unsafe</a>
          <script>try { top.document.body.remove() } catch { document.body.dataset.isolated = "yes" }</script>
          See #4`,
        );
        const write = (...args: string[]) =>
          execFileSync(resolveAoeBinary(), ["session", "task-notes", "1", ...args], { env });
        write("--html-file", html, "--agent", "Codex", "--update", "Checked the draft", "--why", "Names changed");
        write("--agent", "Codex", "--update", "Sent it", "--why", "Review passed");
        const saved = JSON.parse(write().toString());
        expect(saved.entries).toHaveLength(2);
        expect(saved.entries[1]).toMatchObject({ agent: "Codex", update: "Sent it", why: "Review passed" });
        writeFileSync(html, "x".repeat(2 * 1024 * 1024 + 1));
        expect(() => write("--html-file", html)).toThrow(/2 MiB/);
        expect(() => write("--agent", "Codex", "--update", "Missing reason")).toThrow(/--why/);
        expect(JSON.parse(write().toString())).toEqual(saved);
        writeFileSync(html, "");
        write("--details-file", html);
        expect(JSON.parse(write().toString()).html).toEqual(saved.html);
        const file = join(home, "planner-read-token");
        writeFileSync(file, token, { mode: 0o600 });
        Object.assign(env, { AOE_PLANNER_URL: `http://127.0.0.1:${port}/tasks`, AOE_PLANNER_READ_TOKEN_FILE: file });
      },
    });
    await serve.restart();
    const headers = { Authorization: `Bearer ${serve.authToken}` };
    const api = serve.baseUrl + "/api";
    expect((await fetch(api + "/planner/timeline?task=1")).status).toBe(401);
    const timeline = await (await fetch(api + "/planner/timeline?task=1", { headers })).json();
    expect(timeline.tasks[0].notes.html).toContain("Try preview");
    expect(individual).not.toContain("4");
    expect(timeline.linked.map((task: { number: number }) => task.number).sort()).toEqual([2, 3, 4]);
    for (const suffix of ["", "?task=4"]) {
      const other = await (await fetch(api + "/planner/timeline" + suffix, { headers })).json();
      expect(other.tasks.find((t: { number: number }) => t.number === 1)).not.toHaveProperty("notes");
    }
    expect(timeline.linked).toContainEqual(
      expect.objectContaining({ number: 4, responsible: "Morgan", doneAt: rows[3]!.doneAt }),
    );
    const utility = await (await fetch(api + "/task-utility/1", { headers })).json();
    expect(utility).toMatchObject({
      utility: formula,
      source: 2,
      can_refresh: false,
      estimate: null,
      terms: ["Discipline[2027-03]"],
    });
    expect((await fetch(api + "/task-utility/1/refresh", { method: "POST", headers })).status).toBe(403);
    await page.goto(serve.baseUrl + "/?token=" + serve.authToken);
    await clickSidebarSession(page, "Task-synthetic");
    await page.getByTestId("pane-tab-taskinfo").click();
    const pane = page.getByTestId("task-info");
    await expect(pane).toContainText("Inherited from #2");
    await expect(pane).toContainText("Discipline[2027-03]");
    await expect(pane.getByRole("button", { name: "Refresh" })).toHaveCount(0);
    await expect(pane).toContainText("Keep these old notes.");
    await expect(pane).not.toContainText("Required by");
    await expect(pane).toContainText("Names changed");
    await expect(pane).toContainText("Review passed");
    await expect(pane.getByRole("link", { name: "https://example.org/result" })).toHaveAttribute("rel", /noreferrer/);
    await expect(pane.locator("a[href^='javascript:']")).toHaveCount(0);
    const doc = pane.frameLocator('iframe[title="Task notes"]').frameLocator("iframe");
    await expect(doc.locator("body")).toHaveAttribute("data-isolated", "yes");
    await doc.getByText("Try preview").click();
    await expect(doc.getByText("Checked")).toBeVisible();
    const reference = pane.getByRole("link", { name: /Independent/ });
    await reference.hover();
    await expect(pane.getByTestId("task-hover-card")).toContainText("100% done");
    await reference.focus();
    await page.keyboard.press("Escape");
    await expect(pane.getByTestId("task-hover-card")).toHaveCount(0);
    const phone = await page
      .context()
      .browser()!
      .newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await phone.addInitScript(() => localStorage.setItem("aoe-mobile-panel", "taskinfo"));
      await phone.goto(page.url().split("?")[0] + "?token=" + serve.authToken);
      await phone.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Task info" }).tap();
      const mobile = phone.getByTestId("task-info");
      await expect(mobile).toContainText("Names changed");
      await expect(
        mobile.frameLocator('iframe[title="Task notes"]').frameLocator("iframe").getByText("Try preview"),
      ).toBeVisible();
      await mobile.getByRole("link", { name: /Independent/ }).tap();
      await expect(mobile.getByRole("heading", { name: "Independent" })).toBeVisible();
      await expect(mobile.locator("iframe")).toHaveCount(0);
      await expect(mobile).not.toContainText("Review passed");
    } finally {
      await phone.close();
    }
    await reference.click();
    await expect(pane).not.toContainText("Names changed");
    await expect(pane.getByRole("heading", { name: "Independent" })).toBeVisible();
    await expect(pane).toContainText("#4 has no utility.");
  } finally {
    upstream.close();
  }
});
