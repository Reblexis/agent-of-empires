import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";
import type { Page } from "@playwright/test";
import { test, expect } from "./helpers/mockedTest";
import { makeLiveFrame, mockTerminalApis } from "./helpers/terminal-mocks";
import { openLiveSession, scroller } from "./helpers/liveTerminal";

// #4204: a reader scrolled into history must keep their line in view while the rows above it change. Reading
// mode loads the full history into a spacer that reserves one row per pane line, though a line can wrap to
// several; once scrollback is full, its oldest lines are trimmed in a chunk; and a reading window deeper than
// the VT grid's scrollback is served by tmux capture, which numbers lines from an older origin and encodes
// styles differently.
const HISTORY = 400;
const TRIM = 200;
const TMUX_EXTRA = 600;
/** The VT grid ends every row with a reset. */
const vtRow = (line: (i: number) => string) => (i: number) => `${line(i)}\x1b[0m`;
const lineKinds = [
  { name: "lines that fit the grid", line: (i: number) => `L${String(i).padStart(4, "0")} short` },
  { name: "lines that wrap", line: (i: number) => `L${String(i).padStart(4, "0")} ${"x".repeat(400)}` },
];
const scenarios = [
  "history loads above the reader",
  "the oldest scrollback is trimmed",
  "reading switches from the VT grid to tmux",
] as const;
const cases = scenarios.flatMap((scenario) => lineKinds.map((kind) => ({ scenario, ...kind })));

/** The first history line whose first row is in view: always loaded text, never the spacer above it. */
async function firstVisibleLine(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector("[data-live-content]")!;
    const top = content.closest("[data-live-terminal] > div")!.getBoundingClientRect().top;
    for (const row of content.querySelectorAll(":scope > *")) {
      const id = /^L(\d{4}) /.exec(row.textContent ?? "")?.[1];
      const rect = row.getBoundingClientRect();
      if (id && rect.top >= top) return id;
    }
    return null;
  });
}

/** Offset of `L<id>`'s first row from the scroller's top edge, or null when that row is not rendered. */
async function lineOffset(page: Page, id: string) {
  return page.evaluate((id) => {
    const content = document.querySelector("[data-live-content]")!;
    const top = content.closest("[data-live-terminal] > div")!.getBoundingClientRect().top;
    for (const row of content.querySelectorAll(":scope > *")) {
      if ((row.textContent ?? "").startsWith(`L${id} `)) return row.getBoundingClientRect().top - top;
    }
    return null;
  }, id);
}

/** The history line whose text is at the top of the view, counting a wrapped line's later rows as that line. */
async function topLine(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector("[data-live-content]")!;
    const top = content.closest("[data-live-terminal] > div")!.getBoundingClientRect().top;
    let id: string | null = null;
    for (const row of content.querySelectorAll(":scope > *")) {
      id = /^L(\d{4}) /.exec(row.textContent ?? "")?.[1] ?? id;
      if (row.getBoundingClientRect().bottom > top) return id;
    }
    return null;
  });
}

/** Start without history so the first partial frame below controls when the download lands. */
async function scrollIntoHistory(page: Page, line: (i: number) => string) {
  const handle = await openLiveSession(page, await mockTerminalApis(page, { liveHistory: 0 }));
  const debug = page.locator("[data-live-debug]");
  const field = async (key: string) =>
    Number(new RegExp(`${key}=([\\d.]+)`).exec((await debug.textContent()) ?? "")?.[1]);
  const rows = await field("rows");
  const lineH = await field("lineH");

  // Hold back the download until the test supplies it.
  await handle.pushLiveFrame(makeLiveFrame({ rows, history: HISTORY, window: rows * 2, line: vtRow(line) }));

  const el = scroller(page);
  const startTop = await el.evaluate((n) => n.scrollTop);
  await el.hover();
  await page.mouse.wheel(0, -lineH * 8);
  await expect.poll(() => el.evaluate((n) => n.scrollTop)).toBeLessThan(startTop - lineH * 2);
  const fullWindow = rows + HISTORY;
  const requested = () =>
    handle.liveMessages.some((m) => {
      try {
        const msg = JSON.parse(m.toString()) as { type?: string; lines?: number };
        return msg.type === "window" && msg.lines === 4000;
      } catch {
        return false;
      }
    });
  await expect.poll(requested, { message: "the partial frame must request the full history" }).toBe(true);
  return { handle, field, rows, lineH, fullWindow };
}

test.describe("Live terminal scroll anchor", () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

  for (const { scenario, name, line } of cases) {
    test(`${scenario} without moving the reader's line: ${name}`, async ({ page }) => {
      const { handle, field, rows, lineH, fullWindow } = await scrollIntoHistory(page, line);
      const fullFrame = makeLiveFrame({ rows, history: HISTORY, window: fullWindow, line: vtRow(line) });
      if (scenario === "the oldest scrollback is trimmed") {
        await handle.pushLiveFrame(fullFrame);
        await expect.poll(() => field("spacer")).toBe(0);
      }
      const ref = await firstVisibleLine(page);
      expect(ref, "a history line must be in view after scrolling up").not.toBeNull();
      const before = (await lineOffset(page, ref!))!;

      if (scenario === "history loads above the reader") {
        await handle.pushLiveFrame(fullFrame);
        await expect.poll(() => field("spacer")).toBe(0);
      } else if (scenario === "reading switches from the VT grid to tmux") {
        // tmux holds TMUX_EXTRA older lines, so the same window starts that many lines later in its numbering.
        const history = HISTORY + TMUX_EXTRA;
        const tmuxLine = (i: number) =>
          i > TMUX_EXTRA ? line(i - TMUX_EXTRA) : `O${String(i).padStart(4, "0")} older`;
        await handle.pushLiveFrame(makeLiveFrame({ rows, history, window: rows + history, line: tmuxLine }));
        await expect.poll(() => field("hist")).toBe(history);
      } else {
        // The oldest TRIM lines go and one new line arrives, so every remaining line moves up TRIM places.
        const history = HISTORY - TRIM + 1;
        await handle.pushLiveFrame(
          makeLiveFrame({ rows, history, window: rows + history, line: (i) => vtRow(line)(i + TRIM) }),
        );
        await expect.poll(() => field("hist")).toBe(history);
      }

      let after = await lineOffset(page, ref!);
      await expect
        .poll(async () => {
          const prev = after;
          after = await lineOffset(page, ref!);
          return after === prev;
        })
        .toBe(true);

      expect(
        after,
        `L${ref} was ${before}px from the top and is no longer rendered: the reader was moved away`,
      ).not.toBeNull();
      expect(Math.abs(after! - before), `L${ref} moved from ${before}px to ${after}px (lineH ${lineH}px)`).toBeLessThan(
        lineH / 2,
      );
    });
  }

  // #4375: a width change re-wraps tmux's rows, so none match the reader's rows one for one.
  test("a re-wrap at another width keeps the reader's line at the top of the view", async ({ page }) => {
    const line = lineKinds[1]!.line;
    const { handle, field, rows, fullWindow } = await scrollIntoHistory(page, line);
    await handle.pushLiveFrame(makeLiveFrame({ rows, history: HISTORY, window: fullWindow, line: vtRow(line) }));
    await expect.poll(() => field("spacer")).toBe(0);
    const before = await topLine(page);
    expect(before, "a history line must be at the top of the view").not.toBeNull();

    // The same lines, re-wrapped by tmux at 100 columns after a resize.
    const history = Array.from({ length: HISTORY }, (_, i) => line(i + 1)).flatMap((l) => l.match(/.{1,100}/g)!);
    const screen = ["$ ready", ...Array.from({ length: rows - 1 }, () => "")];
    await handle.pushLiveFrame({
      content: [...history, ...screen].join("\n") + "\n",
      rows,
      history: history.length,
      cursor: { x: 8, y: 0 },
    });
    await expect.poll(() => field("hist")).toBe(history.length);

    let after = await topLine(page);
    await expect
      .poll(async () => {
        const prev = after;
        after = await topLine(page);
        return after === prev;
      })
      .toBe(true);
    expect(after, `L${before} was at the top of the view before the re-wrap`).toBe(before);
  });
});

test("Codex scrollback does not blink blank or clip during history refresh", async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 900 });
  const line = (i: number) => `L${i} Codex output`;
  const handle = await openLiveSession(
    page,
    await mockTerminalApis(page, { tool: "codex", liveHistory: 6000, liveHistoryLine: line }),
  );
  await page.getByTestId("pane-tab-timeline").click();
  await expect(page.getByTestId("planner-timeline")).toBeVisible();
  const el = scroller(page);
  const frame = (history: number, window: number) => ({
    ...makeLiveFrame({ rows: 40, history, window, line }),
    cols: handle.livePaneCols.at(-1)!,
  });
  await handle.pushLiveFrame(frame(6000, 4000));
  await el.evaluate((n) => (n.scrollTop = 0));
  await expect.poll(() => topLine(page)).toBe("2041");
  const painted = await el.evaluate(async (n) => {
    const scrolled = new Promise<void>((resolve) => n.addEventListener("scroll", () => resolve(), { once: true }));
    n.scrollTop = n.scrollHeight / 2;
    await scrolled;
    return new Promise<boolean>((resolve) =>
      requestAnimationFrame(() => {
        const box = n.getBoundingClientRect();
        resolve(
          [...n.querySelectorAll("[data-live-content] > *")].some((row) => {
            const rect = row.getBoundingClientRect();
            return !!row.textContent && rect.bottom > box.top && rect.top < box.bottom;
          }),
        );
      }),
    );
  });
  expect(painted).toBe(true);
  await expect.poll(() => topLine(page)).not.toBeNull();
  const before = await topLine(page);
  await handle.pushLiveFrame(frame(6200, 80));
  expect(await topLine(page)).toBe(before);
  await handle.pushLiveFrame(frame(6200, 4000));
  await expect.poll(() => topLine(page)).toBe(before);

  const rowHeight = () => el.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight));
  const originalHeight = await rowHeight();
  const grip = (await page.getByTestId("sidebar-resize-handle").boundingBox())!;
  await page.mouse.move(grip.x + 2, grip.y + 100);
  await page.mouse.down();
  await page.mouse.move(grip.x + 140, grip.y + 100, { steps: 6 });
  await page.mouse.up();
  await expect.poll(rowHeight).toBeLessThan(originalHeight);
  await expect.poll(() => topLine(page)).toBe(before);
});

test.describe("phone history", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  async function readBeforeChat(page: Page) {
    // At 80 columns these fit. Narrowing to 76 adds twenty rows above the reader.
    const line = (i: number) => (i <= 20 ? lineKinds[0].line(i).padEnd(79, "x") : lineKinds[0].line(i));
    const handle = await mockTerminalApis(page, {
      tool: "codex",
      liveHistory: HISTORY,
      liveHistoryLine: line,
      extraSessions: [{ id: "other", title: "other-pane" }],
    });
    await page.route("**/api/sessions/*/reading?*", (r) =>
      r.fulfill({ json: { available: true, messages: [{ role: "user", offset: 1, text: "Check the log" }] } }),
    );
    await page.goto("/");
    await openMobileSidebar(page);
    await clickSidebarSession(page, "pinch-test");
    const open = page.getByTestId("reading-show-terminal");
    await open.tap();
    await handle.waitForLiveReady();
    const total = HISTORY + handle.livePaneRows.at(-1)!;
    const publish = (history = total - handle.livePaneRows.at(-1)!) =>
      handle.pushLiveFrame({
        ...makeLiveFrame({ rows: handle.livePaneRows.at(-1)!, history, window: 4000, line }),
        cols: handle.livePaneCols.at(-1)!,
      });
    // Control the first streamed frame on each reconnect so a fast reply cannot mask a lost anchor.
    await publish();
    const el = scroller(page);
    await el.hover();
    await page.mouse.wheel(0, -850);
    await expect(page.locator("[data-live-cursor]")).toHaveCount(0);
    await el.evaluate((n) => (n.scrollTop = n.scrollHeight / 2));
    await expect.poll(() => lineOffset(page, "0255")).not.toBeNull();
    await el.evaluate((n, offset) => (n.scrollTop += offset + 4), (await lineOffset(page, "0255"))!);
    await expect.poll(() => topLine(page)).toBe("0255");
    const before = (await lineOffset(page, "0255"))!;
    const resize = async (width: number, height: number) => {
      const count = handle.livePaneRows.length;
      await page.getByTestId("terminal-show-reading").tap();
      await expect(el).toHaveCount(0);
      await page.setViewportSize({ width, height });
      await open.tap();
      await expect.poll(() => handle.livePaneRows.length).toBeGreaterThan(count);
      await expect.poll(() => topLine(page)).toBe("0255");
    };
    const refill = async () => {
      const cols = handle.livePaneCols.at(-1)!;
      const lines = Array.from({ length: HISTORY }, (_, k) => line(k + 1)).flatMap((v) =>
        v.match(new RegExp(".{1," + cols + "}", "g"))!,
      );
      expect(lines.length).toBe(420);
      await handle.pushLiveFrame({
        ...makeLiveFrame({
          rows: handle.livePaneRows.at(-1)!,
          history: lines.length,
          window: 4000,
          line: (i) => lines[i - 1]!,
        }),
        cols,
      });
    };
    const check = async () => {
      await expect.poll(() => topLine(page)).toBe("0255");
      expect(Math.abs((await lineOffset(page, "0255"))! - before)).toBeLessThan(1);
      await expect(page.locator("[data-live-cursor]")).toHaveCount(0);
    };
    return { resize, check, refill, handle, el, publish };
  }

  test("row 255 stays in place after Chat changes the terminal height", async ({ page }) => {
    const { resize, check, handle, publish } = await readBeforeChat(page);
    for (const height of [892, 844]) {
      const rows = handle.livePaneRows.at(-1);
      await resize(390, height);
      expect(handle.livePaneRows.at(-1)).not.toBe(rows);
      await publish(189);
      expect(await topLine(page)).toBe("0255");
      if (height === 892) {
        // Wait for the short capture to replace the saved page, beyond the redraw timer.
        await expect.poll(() => lineOffset(page, "0255")).toBeNull();
      }
      await publish();
      await check();
    }
  });

  test("row 255 returns after Chat narrows the grid and a short capture precedes the rewrap", async ({ page }) => {
    const { resize, check, refill, publish } = await readBeforeChat(page);
    await resize(370, 844);
    await publish(189);
    expect(await topLine(page)).toBe("0255");
    await expect.poll(() => lineOffset(page, "0255")).toBeNull();
    await refill();
    await check();
  });

  for (const action of ["scroll", "type", "toolbar", "clear", "change pane"]) {
    test("after Chat a late refill respects " + action, async ({ page }) => {
      const { resize, refill, publish, el, handle } = await readBeforeChat(page);
      await resize(370, 844);
      await publish(189);
      await expect.poll(() => lineOffset(page, "0255")).toBeNull();
      if (action === "scroll") {
        await el.hover();
        await page.mouse.wheel(0, -600);
        await expect.poll(() => el.evaluate((n) => n.scrollTop)).toBeLessThan(1500);
        const chosen = await topLine(page);
        expect(chosen).not.toBeNull();
        await refill();
        await expect.poll(() => topLine(page)).toBe(chosen);
        return;
      }
      if (action === "clear") await publish(0);
      if (action === "change pane") {
        const count = handle.livePaneRows.length;
        await openMobileSidebar(page);
        await clickSidebarSession(page, "other-pane");
        await page.getByTestId("reading-show-terminal").tap();
        await expect.poll(() => handle.livePaneRows.length).toBeGreaterThan(count);
      }
      if (action === "type" || action === "toolbar") {
        if (action === "type") await page.getByLabel("Live terminal input").press("x");
        else await page.getByRole("button", { name: "Tab", exact: true }).tap();
        await expect.poll(() => handle.liveInput.at(-1)?.toString()).toBe(action === "type" ? "x" : "\t");
      }
      await refill();
      await expect.poll(() => el.evaluate((n) => n.scrollHeight - n.clientHeight - n.scrollTop)).toBeLessThan(2);
      await expect(page.locator("[data-live-cursor]")).toHaveCount(1);
    });
  }
});
