// The live terminal view against a real server and tmux: frame transport, compression, size ownership, scrollback.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { once } from "node:events";
import { devices, type Page } from "@playwright/test";
import { test, expect, type ServeHandle, type ServeOptions } from "../helpers/liveTest";
import { resolveAoeBinary, seedSessionViaAoeAdd, waitForSessions } from "../helpers/aoeServe";
import { clickSidebarSession, openMobileSidebar } from "../helpers/sidebar";

test.use({ ...devices["iPhone 13"] });

const serveAgent = (spawnServe: (opts?: ServeOptions) => Promise<ServeHandle>, title: string, agentScript: string) =>
  spawnServe({ seedFn: seedSessionViaAoeAdd({ title, agentScript }) });

async function openLiveSession(page: Page, serve: ServeHandle, title: string, query = "") {
  await page.goto(`${serve.baseUrl}/${query}`);
  await openMobileSidebar(page);
  await clickSidebarSession(page, title);
  await page.locator("[data-live-terminal]").first().waitFor({ state: "visible", timeout: 15_000 });
}

const liveDebug = (page: Page) =>
  page
    .locator("[data-live-debug]")
    .first()
    .textContent()
    .then((t) => t ?? "");
const reportedTransport = async (page: Page) => /transport=(\w+)/.exec(await liveDebug(page))?.[1] ?? null;

/** Fail if the server fell back to snapshots, which cannot hold a half-drawn repaint. */
async function expectGridTransport(page: Page) {
  await expect
    .poll(() => reportedTransport(page), { timeout: 30_000, message: "server reported which transport is live" })
    .not.toBeNull();
  expect(await reportedTransport(page), "the VT grid armed; a snapshot fallback cannot hold a repaint").toBe("grid");
}

test.describe("grid transport", () => {
  test("Codex skips the Weekly subplan table and jumps to Stage 4 above a fixed prompt", async ({
    page,
    spawnServe,
  }) => {
    const serve = await serveAgent(
      spawnServe,
      "weekly",
      String.raw`#!/bin/bash
printf '\e[2J\e[HWeekly subplan\nDay  Main work\n=============\e[6;1HFixed prompt'
while [ ! -f "$HOME/start" ]; do sleep .05; done
printf '\e[1;5r\e[4;1H'
for i in {1..294}; do
  printf 'plan-%03d\n' "$i"
  if ((i % 42 == 0)); then sleep .08; fi
done
printf 'Stage 4\e[r\e[6;1HFixed prompt'
sleep 90
`,
    );
    await openLiveSession(page, serve, "weekly", "?livedebug=1");
    const content = page.locator('[data-term="agent"] [data-live-content]').first();
    await expect(content).toContainText("Fixed prompt", { timeout: 15000 });
    await expectGridTransport(page);
    writeFileSync(join(serve.home, "start"), "");
    await expect(content).toContainText("Stage 4");
    const expected = Array.from({ length: 294 }, (_, i) => `plan-${String(i + 1).padStart(3, "0")}`);
    const tmux = (...args: string[]) => {
      const result = spawnSync("tmux", ["-S", serve.tmuxSocket, ...args], { env: serve.env, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    };
    expect(tmux("capture-pane", "-p", "-S", "-").match(/plan-\d+/g)).toEqual(expected);
    const scroller = page.locator("[data-live-terminal] > div").first();
    // Visit overlapping viewports. Virtualization unmounts the rows between them.
    const read = () =>
      scroller.evaluate(async (el) => {
        const rows = new Map<number, string>();
        const lineHeight = parseFloat(el.style.lineHeight);
        for (let y = 0; y < el.scrollHeight; y += Math.max(1, Math.floor(el.clientHeight / 2))) {
          el.scrollTop = y;
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          for (const row of el.querySelectorAll<HTMLElement>("[data-live-content] > div")) {
            const text = row.textContent?.trim();
            if (text && /^plan-/.test(text)) rows.set(Math.round(row.offsetTop / lineHeight), text);
          }
        }
        return [...rows].sort(([a], [b]) => a - b).map(([, text]) => text);
      });
    await expect.poll(read, { timeout: 8000 }).toEqual(expected);
    const width = () => tmux("display-message", "-p", "#{pane_width}").trim();
    const before = width();
    await page.setViewportSize({ width: 470, height: 860 });
    await expect.poll(width).not.toBe(before);
    await expect.poll(read, { timeout: 8000 }).toEqual(expected);
  });

  test("synchronized-output brackets publish whole frames only", async ({ page, spawnServe }) => {
    test.setTimeout(90_000);
    // Like Claude Code's fullscreen renderer: each repaint clears, paints A, pauses, paints B inside one 2026 bracket.
    const serve = await serveAgent(
      spawnServe,
      "sync-app",
      `#!/bin/bash
printf '\\e[?1049h\\e[?25l'
i=0
while true; do
  i=$((i+1))
  printf '\\e[?2026h\\e[2J\\e[HFRAME-A %d' "$i"
  sleep 0.06
  printf '\\e[3;1HFRAME-B %d\\e[?2026l' "$i"
  sleep 0.12
done
`,
    );
    await openLiveSession(page, serve, "sync-app", "?livedebug=1");
    await expectGridTransport(page);
    const whole = (text: string | null) => {
      const a = /FRAME-A (\d+)/.exec(text ?? "");
      const b = /FRAME-B (\d+)/.exec(text ?? "");
      return a && b && a[1] === b[1] ? a[1]! : null;
    };
    await expect
      .poll(async () => whole(await page.locator('[data-term="agent"] [data-live-content]').textContent()) !== null, {
        timeout: 30_000,
      })
      .toBe(true);

    // Sample far faster than the app repaints; a torn frame pairs A and B from different repaints.
    const result = await page.evaluate(
      () =>
        new Promise<{ torn: string[]; frames: number }>((resolve) => {
          const torn: string[] = [];
          const seen = new Set<string>();
          let samples = 0;
          const timer = setInterval(() => {
            const text = document.querySelector('[data-term="agent"] [data-live-content]')?.textContent ?? "";
            const a = /FRAME-A (\d+)/.exec(text);
            const b = /FRAME-B (\d+)/.exec(text);
            if (!a || !b || a[1] !== b[1]) torn.push(text.replace(/\s+/g, " ").trim().slice(0, 60));
            else seen.add(a[1]!);
            if (++samples >= 150) {
              clearInterval(timer);
              resolve({ torn, frames: seen.size });
            }
          }, 20);
        }),
    );
    expect(result.frames, "the app kept repainting during the sample window").toBeGreaterThan(3);
    expect(result.torn, "no sample showed a half-drawn repaint").toEqual([]);
    await expect
      .poll(() => reportedTransport(page), { timeout: 30_000, message: "server switched to grid transport" })
      .toBe("grid");
  });

  test("a resize keeps the live grid and its OSC 52 forwarding", async ({ page, context, spawnServe }) => {
    test.setTimeout(90_000);
    const marker = `POST_RESEED_${randomUUID().slice(0, 8)}`;
    // Prints the marker and an OSC 52 copy only after the first input byte.
    const serve = await serveAgent(
      spawnServe,
      "clipboard-fallback",
      `#!/bin/bash
printf 'CLIPBOARD_READY\\n'
IFS= read -r -n 1 _
printf '\\n${marker}\\n'
printf '\\e]52;c;YWZ0ZXItcmVzaXpl\\a'
while true; do sleep 1; done
`,
    );
    const session = (await waitForSessions(serve.baseUrl)).find((s) => s.title === "clipboard-fallback");
    if (!session) throw new Error("clipboard fixture session was not seeded");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const socketUrl = new URL(`/sessions/${session.id}/live-ws`, serve.baseUrl);
    socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";

    type ResizeWindow = typeof window & {
      __liveResize: {
        socket?: WebSocket;
        send: WebSocket["send"];
        connections: number;
        events: Array<{ type: "transport"; grid: boolean } | { type: "close"; code: number }>;
      };
    };
    // Journal the pinned socket and drop client resizes so only the explicit one below applies.
    await page.addInitScript((socketUrl) => {
      const original = WebSocket.prototype.send;
      const state: ResizeWindow["__liveResize"] = { send: original, connections: 0, events: [] };
      (window as ResizeWindow).__liveResize = state;
      const sockets = new WeakSet<WebSocket>();
      const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage")!;
      Object.defineProperty(WebSocket.prototype, "onmessage", {
        configurable: true,
        get() {
          return desc.get!.call(this) as unknown;
        },
        set(this: WebSocket, handler: ((ev: MessageEvent) => void) | null) {
          if (this.url === socketUrl && handler && !sockets.has(this)) {
            sockets.add(this);
            state.connections += 1;
            state.socket ??= this;
            this.addEventListener("close", (event) => state.events.push({ type: "close", code: event.code }));
            this.addEventListener("message", (event) => {
              if (typeof event.data !== "string") return;
              const message = JSON.parse(event.data) as { type?: string; grid: boolean };
              if (message.type === "transport") state.events.push({ type: "transport", grid: message.grid });
            });
          }
          desc.set!.call(this, handler);
        },
      });
      WebSocket.prototype.send = function (data: Parameters<WebSocket["send"]>[0]) {
        if (this.url === socketUrl && typeof data === "string") {
          try {
            if ((JSON.parse(data) as { type?: string }).type === "resize") return;
          } catch {
            // Non-JSON text frames pass through.
          }
        }
        return original.call(this, data);
      };
    }, socketUrl.href);

    const paneGeometry = () => {
      const result = spawnSync(
        "tmux",
        ["-S", serve.tmuxSocket, "list-panes", "-a", "-F", "#{pane_width} #{pane_height}"],
        { env: serve.env, encoding: "utf8" },
      );
      const [cols, rows] = result.stdout.trim().split(/\s+/).map(Number);
      return result.status === 0 && cols && rows ? { cols, rows } : undefined;
    };

    await openLiveSession(page, serve, "clipboard-fallback", "?livedebug=1");
    const terminal = page.locator('[data-term="agent"] [data-live-terminal]');
    await expect(terminal.locator("[data-live-content]")).toContainText("CLIPBOARD_READY", { timeout: 30_000 });
    await expect
      .poll(() => page.evaluate(() => (window as ResizeWindow).__liveResize.events[0]), { timeout: 30_000 })
      .toEqual({ type: "transport", grid: true });
    await page.evaluate(() => navigator.clipboard.writeText(""));
    let geometry: { cols: number; rows: number } | undefined;
    await expect
      .poll(() => (geometry = paneGeometry() ?? geometry), {
        timeout: 15_000,
        message: "isolated tmux pane exposed its geometry",
      })
      .toBeDefined();
    const resized = { cols: geometry!.cols + 1, rows: geometry!.rows + 1 };
    await page.evaluate(({ cols, rows }) => {
      const { socket, send } = (window as ResizeWindow).__liveResize;
      if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error("pinned live WebSocket is not open");
      send.call(socket, JSON.stringify({ type: "resize", cols, rows }));
    }, resized);
    await expect
      .poll(paneGeometry, { timeout: 15_000, message: "tmux applied both resize dimensions" })
      .toEqual(resized);
    // rows comes from the received frame, unlike the client's render column count.
    await expect(terminal.locator("[data-live-debug]")).toContainText(new RegExp(`\\brows=${resized.rows}\\b`), {
      timeout: 30_000,
    });
    await terminal.click();
    await page.keyboard.type("c");
    await expect
      .poll(
        () =>
          terminal.evaluate((root) => ({
            rows: Number(/\brows=(\d+)\b/.exec(root.querySelector("[data-live-debug]")?.textContent ?? "")?.[1]),
            output: root.querySelector("[data-live-content]")?.textContent ?? "",
          })),
        { timeout: 30_000, message: "the resized frame rendered output caused by the later input" },
      )
      .toEqual({ rows: resized.rows, output: expect.stringContaining(marker) });
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()), {
        timeout: 30_000,
        message: "OSC 52 emitted after the resize reached the same viewer",
      })
      .toBe("after-resize");
    const journal = await page.evaluate(() => {
      const { socket, connections, events } = (window as ResizeWindow).__liveResize;
      return { connections, events, open: socket?.readyState === WebSocket.OPEN };
    });
    expect(journal.connections, "no replacement viewer before the post-resize output and clipboard").toBe(1);
    expect(journal.open, "the pinned viewer is still open").toBe(true);
    expect(
      journal.events.filter((event) => event.type !== "transport" || !event.grid),
      "no close or transient fallback from the initial grid announcement through the witness",
    ).toEqual([]);
  });

  test("a streaming agent is delivered as row patches after the first frame", async ({ page, spawnServe }) => {
    test.setTimeout(90_000);
    const serve = await serveAgent(
      spawnServe,
      "patch-stream",
      `#!/bin/bash\necho "PATCH_READY"\ni=0\nwhile true; do i=$((i+1)); echo "patch line $i"; sleep 0.15; done\n`,
    );
    await openLiveSession(page, serve, "patch-stream", "?livedebug=1");
    await expectGridTransport(page);
    await page
      .locator("[data-live-content]")
      .filter({ hasText: /patch line \d+/ })
      .waitFor({ state: "attached", timeout: 30_000 });

    const counters = async () => {
      const m = /frames=(\d+) patches=(\d+) resyncs=(\d+)/.exec(await liveDebug(page));
      return m ? { frames: Number(m[1]), patches: Number(m[2]), resyncs: Number(m[3]) } : null;
    };
    await expect
      .poll(async () => (await counters())?.patches ?? 0, { timeout: 20_000, message: "row patches arrived" })
      .toBeGreaterThan(3);
    const first = (await counters())!;
    // Each appended line slides the window: a patch carries `shift` plus one row.
    await expect
      .poll(async () => (await counters())?.patches ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(first.patches + 3);
    const later = (await counters())!;
    expect(later.resyncs, "continuity never broke").toBe(0);
    expect(later.frames, "steady streaming did not fall back to full frames").toBeLessThanOrEqual(first.frames + 1);
  });
});

test("live frames arrive compressed (binary) and render through the inflater", async ({ page, spawnServe }) => {
  test.setTimeout(90_000);
  const serve = await serveAgent(
    spawnServe,
    "compression-test",
    `#!/bin/bash\necho "COMPRESS_READY"\ni=0\nwhile true; do i=$((i+1)); echo "compress line $i"; sleep 0.2; done\n`,
  );
  // Count live-ws payload types via the onmessage setter the app uses, and record sent control text.
  await page.addInitScript(() => {
    const w = window as unknown as { __LIVE_WS_FRAMES__: { text: number; binary: number }; __LIVE_WS_SENT__: string[] };
    w.__LIVE_WS_FRAMES__ = { text: 0, binary: 0 };
    w.__LIVE_WS_SENT__ = [];
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data: Parameters<WebSocket["send"]>[0]) {
      if (this.url.includes("live-ws") && typeof data === "string") w.__LIVE_WS_SENT__.push(data);
      return origSend.call(this, data);
    };
    const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage")!;
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: true,
      get() {
        return desc.get!.call(this) as unknown;
      },
      set(this: WebSocket, handler: ((ev: MessageEvent) => void) | null) {
        const wrapped = handler
          ? (ev: MessageEvent) => {
              if (this.url.includes("live-ws"))
                w.__LIVE_WS_FRAMES__[typeof ev.data === "string" ? "text" : "binary"] += 1;
              handler.call(this, ev);
            }
          : handler;
        desc.set!.call(this, wrapped);
      },
    });
  });
  await openLiveSession(page, serve, "compression-test");
  // The ready marker scrolls away on a slow worker, so wait for streamed lines.
  await page
    .locator("[data-live-content]")
    .filter({ hasText: /compress line \d+/ })
    .waitFor({ state: "attached", timeout: 30_000 });
  const sent = await page.evaluate(() => (window as unknown as { __LIVE_WS_SENT__: string[] }).__LIVE_WS_SENT__);
  expect(
    sent.some((s) => s.includes('"caps"')),
    "client advertised the deflate capability",
  ).toBe(true);

  // Connections start in text mode and switch once the server processes `caps`, so poll for binary.
  const binaryCount = () =>
    page.evaluate(() => (window as unknown as { __LIVE_WS_FRAMES__: { binary: number } }).__LIVE_WS_FRAMES__.binary);
  await expect
    .poll(binaryCount, { timeout: 15_000, message: "frames arrived as compressed binary messages" })
    .toBeGreaterThan(0);
  const binaryBefore = await binaryCount();
  const lastLine = () =>
    page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("[data-live-content] > div"));
      for (let i = rows.length - 1; i >= 0; i--) {
        const m = /compress line (\d+)/.exec(rows[i]!.textContent ?? "");
        if (m) return Number(m[1]);
      }
      return 0;
    });
  // Later frames ride the same deflate stream; the counter increments before the app paints.
  const before = await lastLine();
  await expect.poll(lastLine, { timeout: 15_000 }).toBeGreaterThan(before);
  expect(await binaryCount()).toBeGreaterThan(binaryBefore);
});

test("scrollback remains available through the web capture limit", async ({ page, spawnServe }) => {
  test.setTimeout(90_000);
  // 2,500 lines exceed the VT seed cache (2,000) but not the advertised 4,000-line capture.
  const serve = await spawnServe({
    seedFn: seedSessionViaAoeAdd({
      title: "scrollback-test",
      agentScript: `#!/bin/bash\nfor i in $(seq 1 2500); do echo "scrollline $i"; done\necho "PROMPT_READY"\nwhile true; do sleep 1; done\n`,
      prepare: (_dir, env) => {
        // Raise the history limit on the pinned socket before the agent pane exists.
        for (const args of [
          ["new-session", "-d", "-s", "history-bootstrap", "sleep 30"],
          ["set-option", "-g", "history-limit", "4000"],
        ]) {
          const res = spawnSync("tmux", ["-S", env.AOE_TMUX_SOCKET!, ...args], { env });
          if (res.status !== 0) throw new Error(String(res.stderr));
        }
      },
    }),
  });
  await openLiveSession(page, serve, "scrollback-test");
  await page
    .locator("[data-live-content]")
    .filter({ hasText: "PROMPT_READY" })
    .waitFor({ state: "attached", timeout: 30_000 });
  const scroller = page.locator("[data-live-terminal] > div").first();
  // More than one screenful is already loaded above the live edge.
  await expect
    .poll(() =>
      scroller.evaluate((el) => {
        const rows = Array.from(el.querySelectorAll("[data-live-content] > div")) as HTMLElement[];
        const h = rows.length >= 2 ? rows[rows.length - 1]!.getBoundingClientRect().height : 16;
        const nums = rows.flatMap((r) => {
          const n = /scrollline (\d+)/.exec(r.textContent ?? "")?.[1];
          return n ? [Number(n)] : [];
        });
        return nums.length > 0 && Math.max(...nums) - Math.min(...nums) > Math.round(el.clientHeight / h);
      }),
    )
    .toBe(true);

  // The oldest 500 lines must come from tmux via the capture fallback.
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect
    .poll(
      () =>
        scroller.evaluate((el) => {
          const top = el.scrollTop;
          const bottom = top + el.clientHeight;
          return Array.from(el.querySelectorAll("[data-live-content] > div"))
            .filter((row): row is HTMLElement => row instanceof HTMLElement)
            .filter((row) => row.offsetTop >= top && row.offsetTop < bottom)
            .map((row) => row.textContent ?? "")
            .join("|");
        }),
      { timeout: 10_000 },
    )
    .toMatch(/^scrollline 1\s*\|/);
});

test.describe("size ownership", () => {
  const PROMPT = "READY>";
  // Scrollback, then a parked prompt redrawn with a bare CR on SIGWINCH like a real agent.
  const PROMPTBOX = `#!/bin/bash
for i in $(seq 1 30); do echo "line-$i"; done
printf '${PROMPT} '
trap "printf '\\r${PROMPT} '" WINCH
while true; do sleep 1; done
`;
  const ON_PROMPT = { promptRows: 1, cursor: "on the prompt row" };

  async function openPhones(browser: import("@playwright/test").Browser, serve: ServeHandle) {
    const ctxA = await browser.newContext({ ...devices["iPhone 13"] });
    const ctxB = await browser.newContext({ ...devices["iPhone 13"], viewport: { width: 360, height: 740 } });
    const open = async (page: Page) => {
      await openLiveSession(page, serve, "takeover-test");
      await expect.poll(() => page.locator("[data-live-content]").innerText(), { timeout: 15_000 }).toContain(PROMPT);
    };
    return { ctxA, ctxB, a: await ctxA.newPage(), b: await ctxB.newPage(), open };
  }

  /**
   * Prompt row count plus the cursor's offset from it, phrased so a mismatch reports the offset. The WINCH redraw
   * never adds a newline, so a second prompt row means the grid put the cursor on a row the pane never had (#3824).
   */
  const promptAlignment = (page: Page) =>
    page.evaluate((prompt) => {
      const content = document.querySelector("[data-live-content]");
      const cursor = document.querySelector("[data-live-cursor]");
      if (!content || !cursor) return { promptRows: -1, cursor: "no live content" };
      const promptRows = Array.from(content.children).filter(
        (el) => !el.hasAttribute("data-live-cursor") && (el.textContent ?? "").includes(prompt),
      );
      if (!promptRows[0]) return { promptRows: 0, cursor: "no prompt row" };
      const rect = promptRows[0].getBoundingClientRect();
      const delta = cursor.getBoundingClientRect().top - rect.top;
      const offBy = rect.height > 0 ? Math.round(delta / rect.height) : Number.NaN;
      return {
        promptRows: promptRows.length,
        cursor: Math.abs(delta) < 2 ? "on the prompt row" : `${offBy} rows off (${delta.toFixed(1)}px)`,
      };
    }, PROMPT);

  test("another device never blocks typing or shows a takeover prompt and both views stay in sync", async ({
    browser,
    spawnServe,
  }) => {
    test.setTimeout(120_000);
    const serve = await serveAgent(
      spawnServe,
      "takeover-test",
      `#!/bin/bash
stty -echo
printf 'READY> '
while IFS= read -r line; do printf '\nSYNC:%s\nREADY> ' "$line"; done
`,
    );
    const { ctxA, ctxB, a, b, open } = await openPhones(browser, serve);
    const input = (page: Page) => page.locator('[data-term="agent"] textarea');
    const output = (page: Page) => page.locator('[data-term="agent"] [data-live-content]');
    try {
      await open(a);
      await open(b);
      // The second viewer has received a real screen while a healthy first viewer owns the size.
      await expect(b.locator("[data-live-takeover]")).toHaveCount(0);
      for (const [sender, message] of [
        [b, "phone"],
        [a, "desktop"],
        [b, "phone-again"],
      ] as const) {
        await input(sender).fill(message);
        await input(sender).press("Enter");
        for (const viewer of [a, b]) await expect(output(viewer)).toContainText(`SYNC:${message}`);
      }
      // Independent sockets can send together without either losing its complete input batch.
      await Promise.all([input(a).fill("simultaneous-a\n"), input(b).fill("simultaneous-b\n")]);
      for (const viewer of [a, b]) {
        await expect(output(viewer)).toContainText("SYNC:simultaneous-a");
        await expect(output(viewer)).toContainText("SYNC:simultaneous-b");
      }
      await b.reload();
      await expect(output(b)).toContainText("SYNC:simultaneous-a");
      await expect(b.locator("[data-live-takeover]")).toHaveCount(0);
      await input(b).fill("reconnected");
      await input(b).press("Enter");
      for (const viewer of [a, b]) await expect(output(viewer)).toContainText("SYNC:reconnected");
      await ctxA.close();
      await input(b).fill("owner-closed");
      await input(b).press("Enter");
      await expect(output(b)).toContainText("SYNC:owner-closed");
      await b.screenshot({ path: test.info().outputPath("multi-device-sync.png") });
    } finally {
      await ctxA.close().catch(() => {});
      await ctxB.close();
    }
  });

  test("a released size lock recovers without a prompt or cursor drift", async ({ browser, spawnServe }) => {
    test.setTimeout(120_000);
    const serve = await serveAgent(spawnServe, "takeover-test", PROMPTBOX);
    const { ctxA, ctxB, a, b, open } = await openPhones(browser, serve);
    try {
      await open(a);
      await open(b);
      await expect(b.locator("[data-live-takeover]")).toHaveCount(0);
      await ctxA.close();
      await expect.poll(() => promptAlignment(b), { timeout: 15_000 }).toEqual(ON_PROMPT);
    } finally {
      await ctxA.close().catch(() => {});
      await ctxB.close();
    }
  });

  test("a silent disconnected owner expires and the visible viewer recovers", async ({ page, spawnServe }) => {
    const serve = await serveAgent(spawnServe, "takeover-test", PROMPTBOX);
    const session = (await waitForSessions(serve.baseUrl)).find((s) => s.title === "takeover-test")!;
    const ensured = await fetch(`${serve.baseUrl}/api/sessions/${session.id}/ensure`, { method: "POST" });
    expect(ensured.status).toBe(200);
    await ensured.body?.cancel();
    const name = `${serve.tmuxPrefix}takeover-test_${session.id.slice(0, 8)}`;
    const owner = () => {
      const result = spawnSync("tmux", ["-S", serve.tmuxSocket, "show-option", "-qv", "-t", name, "@aoe_size_owner"], {
        env: serve.env,
        encoding: "utf8",
        timeout: 5_000,
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    // Keep TCP open and drain frames, but never answer a WebSocket Ping. This is the
    // server's view of a browser whose network vanished without a Close frame.
    const url = new URL(serve.baseUrl);
    const ghost = createConnection({ host: url.hostname, port: Number(url.port) });
    try {
      await once(ghost, "connect");
      const upgraded = once(ghost, "data");
      ghost.write(
        `GET /sessions/${session.id}/live-ws HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`,
      );
      const [response] = await upgraded;
      expect(response.toString()).toContain("101 Switching Protocols");
      ghost.resume();
      const payload = Buffer.from(JSON.stringify({ type: "claim_if_vacant" }));
      const mask = randomBytes(4);
      const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]!));
      ghost.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
      await expect.poll(owner).toMatch(/^live-/);
      const ghostOwner = owner();

      await openLiveSession(page, serve, "takeover-test");
      await expect(page.locator("[data-live-takeover]")).toHaveCount(0);
      await expect
        .poll(
          () => {
            const current = owner();
            return current.startsWith("live-") && current !== ghostOwner;
          },
          { timeout: 25_000 },
        )
        .toBe(true);
      await expect.poll(() => promptAlignment(page)).toEqual(ON_PROMPT);
      // A healthy browser answers native pings even when the agent is idle.
      const recoveredOwner = owner();
      await page.waitForTimeout(16_000);
      expect(owner()).toBe(recoveredOwner);
      await expect(page.locator("[data-live-takeover]")).toHaveCount(0);
    } finally {
      ghost.destroy();
    }
  });
});

test("HTTP sends normalize trailing breaks after paste delimiters without losing internal content", async ({
  spawnServe,
}) => {
  const serve = await serveAgent(
    spawnServe,
    "http-byte-capture",
    `#!/bin/bash
set -e
stty raw -echo
printf '\\e[?2004l'
exec python3 -u -c 'import os
f = open(os.path.join(os.environ["HOME"], "received.bin"), "ab", buffering=0)
open(os.path.join(os.environ["HOME"], "ready"), "w").close()
while True:
 b = os.read(0, 1)
 if not b: break
 f.write(b)
'
`,
  );
  for (const tool of ["tmux", "stty", "python3"]) {
    const result = spawnSync("bash", ["-c", 'command -v "$1"', "bash", tool], {
      env: serve.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.error, tool).toBeUndefined();
    expect(result.status, `required terminal capture tool: ${tool}`).toBe(0);
  }
  const session = (await waitForSessions(serve.baseUrl)).find((s) => s.title === "http-byte-capture");
  if (!session) throw new Error("HTTP capture session was not seeded");
  const ensured = await fetch(`${serve.baseUrl}/api/sessions/${session.id}/ensure`, { method: "POST" });
  expect(ensured.status).toBe(200);
  await ensured.body?.cancel();
  await expect.poll(() => existsSync(join(serve.home, "ready")), { timeout: 15_000 }).toBe(true);

  const tmux = (...args: string[]) => {
    const result = spawnSync("tmux", ["-S", serve.tmuxSocket, ...args], {
      env: serve.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return result.stdout;
  };
  const name = `${serve.tmuxPrefix}http-byte-capture_${session.id.slice(0, 8)}`;
  const panes = tmux("list-panes", "-a", "-F", "#{session_name} #{window_index} #{pane_id}")
    .trim()
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([sessionName, window]) => sessionName === name && window === "0");
  expect(panes).toHaveLength(1);
  const pane = panes[0][2];
  const P = "0123456789abcdef";
  const cases = [
    { label: "control", message: P, bytes: P + "\r", status: 200 },
    { label: "LF", message: P + "\n", bytes: P + "\r", status: 200 },
    { label: "CRLF", message: P + "\r\n", bytes: P + "\r", status: 200 },
    { label: "delimiters", message: "\x1b[200~" + P + "\n\x1b[201~", bytes: P + "\r", status: 200 },
    { label: "internal breaks", message: P + "\nX\rY\r\n", bytes: P + "\rX\rY\r", status: 200 },
    { label: "spaces", message: P + " \t\n", bytes: P + " \t\r", status: 200 },
    { label: "only breaks", message: "\x1b[200~\r\n\n\x1b[201~", bytes: "", status: 400 },
  ];
  const file = join(serve.home, "received.bin");
  let expected = Buffer.alloc(0);
  for (const [index, { label, message, bytes, status }] of cases.entries()) {
    const response = await fetch(`${serve.baseUrl}/api/sessions/${session.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, revive: false }),
    });
    expect(response.status, label).toBe(status);
    expect(await response.json(), label).toEqual(status === 200 ? { sent: true } : { error: "message_empty" });
    // The new sentinel is consumed only after all bytes from this response's send.
    tmux("send-keys", "-t", pane, "-H", "1e");
    await expect
      .poll(() => readFileSync(file).filter((byte) => byte === 0x1e).length, { timeout: 10_000, message: label })
      .toBe(index + 1);
    expected = Buffer.concat([expected, Buffer.from(bytes), Buffer.from([0x1e])]);
    expect(readFileSync(file), label).toEqual(expected);
  }
});

test("size ownership never blocks binary or pasted input and read-only rejects both", async ({ page, spawnServe }) => {
  for (const readOnly of [false, true]) {
    const serve = await spawnServe({
      readOnly,
      seedFn: (seedEnv) => {
        seedSessionViaAoeAdd({
          title: "shared-input",
          agentScript: `#!/bin/bash
stty raw -echo
printf '\\e[?2004l'
exec python3 -u -c 'import os
f = open(os.path.join(os.environ["HOME"], "shared-input.bin"), "ab", buffering=0)
while True:
 b = os.read(0, 4096)
 if not b: break
 f.write(b)
'
`,
        })(seedEnv);
        // Seed a running pane before starting the read-only daemon.
        const started = spawnSync(resolveAoeBinary(), ["session", "start", "shared-input"], { env: seedEnv.env });
        expect(started.status, started.stderr?.toString()).toBe(0);
      },
    });
    const session = (await waitForSessions(serve.baseUrl)).find((s) => s.title === "shared-input")!;
    const file = join(serve.home, "shared-input.bin");
    await expect.poll(() => existsSync(file)).toBe(true);
    await page.goto(serve.baseUrl);
    const ownership = await page.evaluate(async (id) => {
      const connect = () =>
        new Promise<WebSocket>((resolve) => {
          const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/sessions/${id}/live-ws`);
          ws.onopen = () => resolve(ws);
        });
      const resize = (ws: WebSocket, cols = 80) =>
        new Promise<boolean>((resolve) => {
          const listen = (ev: MessageEvent) => {
            if (typeof ev.data !== "string") return;
            const message = JSON.parse(ev.data) as { type?: string; is_owner: boolean };
            if (message.type !== "size_owner") return;
            ws.removeEventListener("message", listen);
            resolve(message.is_owner);
          };
          ws.addEventListener("message", listen);
          ws.send(JSON.stringify({ type: "resize", cols, rows: 24 }));
        });
      const a = await connect();
      const ownedA = await resize(a);
      const b = await connect();
      const ownedB = await resize(b, 52);
      // The size-owner reply is an ordered processing fence after each input batch.
      await Promise.all(
        [a, b].map(async (ws, index) => {
          ws.send(new Uint8Array());
          ws.send(JSON.stringify({ type: "paste", text: "", submit: false }));
          ws.send(new TextEncoder().encode(index ? "B2" : "A1"));
          ws.send(JSON.stringify({ type: "paste", text: index ? "P2" : "P1", submit: false }));
          await resize(ws, index ? 52 : 80);
        }),
      );
      a.close();
      b.close();
      return [ownedA, ownedB];
    }, session.id);
    expect(ownership).toEqual([true, false]);
    const size = spawnSync("tmux", ["-S", serve.tmuxSocket, "list-panes", "-a", "-F", "#{pane_width} #{pane_height}"], {
      env: serve.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(size.status).toBe(0);
    expect(size.stdout.trim()).toBe("80 24");
    if (readOnly) {
      expect(readFileSync(file).toString()).toBe("");
    } else {
      await expect.poll(() => readFileSync(file).length).toBe(8);
      const bytes = readFileSync(file).toString();
      // Concurrent batches can interleave, each complete message arrives exactly once.
      expect(bytes.match(/A1|B2|P1|P2/g)?.sort()).toEqual(["A1", "B2", "P1", "P2"]);
      expect(bytes.indexOf("A1")).toBeLessThan(bytes.indexOf("P1"));
      expect(bytes.indexOf("B2")).toBeLessThan(bytes.indexOf("P2"));
    }
  }
});
