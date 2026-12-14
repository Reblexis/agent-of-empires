import { test, expect, observeFor } from "./helpers/mockedTest";
import type { MockHandle } from "./helpers/terminal-mocks";
import { openLiveSession, openLiveTerminal, scroller } from "./helpers/liveTerminal";
import { clickSidebarSession, openMobileSidebar } from "./helpers/sidebar";
import { mockTerminalApis, seedSettings } from "./helpers/terminal-mocks";
import { iPhone13 } from "./helpers/viewports";

const pastes = (handle: MockHandle) =>
  handle.liveMessages.flatMap((message) => {
    try {
      const parsed = JSON.parse(message.toString()) as { type?: string };
      return parsed.type === "paste" ? [parsed] : [];
    } catch {
      return [];
    }
  });

test.describe("Live terminal mobile controls", () => {
  test.use(iPhone13);

  test("the sheet clears the home indicator, typing stays in it, and Send pastes once and drops focus", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { bottom: 34 } } as never);
    const handle = await openLiveTerminal(page, { mobile: true });
    const typedBefore = handle.liveInput.length;

    await page.getByRole("button", { name: "Compose" }).tap();
    const message = page.getByRole("textbox", { name: "Message" });
    await expect(message).toBeFocused();
    const sheet = page.getByRole("dialog", { name: "Compose" });
    expect(
      await sheet.evaluate(
        (el) => el.closest("[data-term]")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom,
      ),
    ).toBe(34);
    await page.keyboard.type("first line");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await page.getByRole("button", { name: "Send" }).tap();

    await expect(sheet).toHaveCount(0);
    await expect(page.getByLabel("Live terminal input")).not.toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect.poll(() => pastes(handle)).toEqual([{ type: "paste", text: "first line\nsecond", submit: true }]);
    expect(handle.liveInput.length).toBe(typedBefore);
  });

  for (const chord of ["Control+Enter", "Meta+Enter"]) {
    test(`${chord} pastes once and hands focus to the terminal`, async ({ page }) => {
      const handle = await openLiveTerminal(page, { mobile: true });
      const typedBefore = handle.liveInput.length;

      await page.getByRole("button", { name: "Compose" }).tap();
      await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
      await page.keyboard.type("go");
      await page.keyboard.press(chord);

      await expect(page.getByRole("dialog", { name: "Compose" })).toHaveCount(0);
      await expect(page.getByLabel("Live terminal input")).toBeFocused();
      await expect.poll(() => pastes(handle)).toEqual([{ type: "paste", text: "go", submit: true }]);
      expect(handle.liveInput.length).toBe(typedBefore);
    });
  }

  test("the default key row fits one line, and an eight-key row still does not scroll", async ({ page }) => {
    const handle = await openLiveTerminal(page, { mobile: true });
    const row = ["Escape", "Tab", "Ctrl", "Paste from clipboard", "Compose"];
    for (const name of [...row, "Enter"]) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Tab", exact: true }).tap();
    await expect.poll(() => handle.liveInput.map((b) => b.toString())).toContain("\t");

    await seedSettings(page, {
      mobileToolbarKeys: ["esc", "tab", "shift-tab", "ctrl", "backspace", "enter", "paste", "compose"],
    });
    await page.reload();
    await openMobileSidebar(page);
    await clickSidebarSession(page, "pinch-test");
    const enter = page.getByRole("button", { name: "Enter", exact: true });
    await expect(enter).toBeVisible();
    expect((await enter.boundingBox())!.width).toBeGreaterThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("the key row sits low and inset from the corners without a keyboard, and keeps the full inset with one", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { bottom: 34 } } as never);
    await openLiveTerminal(page, { mobile: true });
    const esc = page.getByRole("button", { name: "Escape" });
    const layout = () =>
      esc.evaluate((key) => {
        const bar = key.parentElement!.getBoundingClientRect();
        const cap = key.getBoundingClientRect();
        return {
          barGap: key.closest("[data-term]")!.getBoundingClientRect().bottom - bar.bottom,
          keyGap: bar.bottom - cap.bottom,
          left: cap.left,
          height: cap.height,
        };
      });
    // 34 - 8 below the keys, and 0.7 * 34 in from each corner.
    const closed = await layout();
    expect(closed).toMatchObject({ barGap: 0, keyGap: 26, height: 36 });
    expect(closed.left).toBeCloseTo(23.8, 0);

    await page.getByLabel("Live terminal input").focus();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { configurable: true, value: innerHeight - 320 });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect.poll(async () => (await layout()).keyGap).toBe(40);
    expect(await layout()).toMatchObject({ barGap: 320 - 34, left: 8, height: 40 });
  });

  test("joystick edge taps stay on the pad when the toolbar wraps", async ({ page }) => {
    await page.setViewportSize({ width: 349, height: 844 });
    const handle = await openLiveTerminal(page, { mobile: true });
    const pad = page.getByLabel("Arrow keys joystick");
    const box = (await pad.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    // Chromium can redirect a real touch even when elementFromPoint returns the pad.
    const hits = await pad.evaluateHandle((el) => {
      const events: string[] = [];
      const record = (event: Event) => {
        if (el.contains(event.target as Node)) events.push(event.type);
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      for (const type of ["pointerdown", "touchstart"])
        window.addEventListener(type, record, { capture: true, passive: false });
      return events;
    });
    for (const [x, y] of [
      [cx, box.y + 1],
      [cx, box.y + box.height - 1],
      [box.x + 1, cy],
      [box.x + box.width - 1, cy],
    ]) {
      await page.touchscreen.tap(x, y);
      expect(await hits.evaluate((events) => events.splice(0)), `tap at ${x},${y}`).toEqual([
        "pointerdown",
        "touchstart",
      ]);
    }
    expect(handle.liveInput).toEqual([]);
  });

  test("dragging the joystick sends arrows and never opens the sidebar", async ({ page }) => {
    const handle = await openLiveTerminal(page, { mobile: true });
    const pad = page.getByRole("group", { name: "Arrow keys joystick" });
    const box = (await pad.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, x: number, y: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y }],
      } as never);
    const typedBefore = handle.liveInput.length;
    await touch("touchStart", cx, cy);
    for (const step of [4, 8, 16, 24, 30]) await touch("touchMove", cx - step, cy);
    await touch("touchEnd", cx - 30, cy);
    await expect.poll(() => handle.liveInput.slice(typedBefore).map((b) => b.toString())).toContain("\x1b[D");

    // A swipe this long opens the sidebar from the terminal, but not when it runs over the joystick.
    const sidebarOpen = () =>
      page.evaluate(() => {
        const r = document.querySelector('[data-testid="sidebar-session-row"]')?.getBoundingClientRect();
        return !!r && r.x >= 0 && r.width > 0;
      });
    const swipeRight = (selector: string) =>
      page.evaluate((selector) => {
        const target = document.querySelector<HTMLElement>(selector)!;
        const fire = (type: string, x: number) => {
          const t = new Touch({ identifier: 7, target, clientX: x, clientY: 400 });
          const lifted = type === "touchend";
          target.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: lifted ? [] : [t],
              changedTouches: [t],
            }),
          );
        };
        fire("touchstart", 60);
        fire("touchmove", 120);
        fire("touchmove", 200);
        fire("touchend", 200);
      }, selector);
    await swipeRight("[data-arrow-joystick]");
    await observeFor(page, 400, async () => expect(await sidebarOpen()).toBe(false));
    await swipeRight("[data-live-terminal] > div");
    await expect.poll(sidebarOpen).toBe(true);
  });
});

test.describe("Codex mobile controls", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  for (const mobileFontSize of [8, 14]) {
    test(`the joystick and keyboard keep the Codex prompt visible at ${mobileFontSize}px`, async ({ page }) => {
      const handle = await mockTerminalApis(page, { tool: "codex", liveHistory: 0 });
      await page.route("**/api/sessions/*/reading?*", (route) =>
        route.fulfill({ json: { available: true, messages: [{ role: "user", offset: 1, text: "Check" }] } }),
      );
      await openLiveSession(page, handle, { mobile: true, waitForLive: false, settings: { mobileFontSize } });
      await page.getByTestId("reading-show-terminal").tap();
      await handle.waitForLiveReady();
      const lines = [
        "› 1. Yes, proceed (y)",
        "  2. Yes, and don't ask again for commands that start with `mkdir isolated-",
        "     approval-example` (p)",
        "  3. No, and tell Codex what to do differently (esc)",
        "",
        "  Press enter to confirm or esc to cancel",
      ];
      const rows = 64;
      const menu = {
        rows,
        cols: 80,
        history: 0,
        cursor: null,
        content: [...Array(rows - lines.length).fill(""), ...lines].join("\n") + "\n",
      };
      await handle.pushLiveFrame(menu);
      const grid = scroller(page);
      await expect(grid).toContainText("approval-example");
      await expect(grid).toContainText("enter to confirm");
      const bounds = (await grid.boundingBox())!;
      for (const control of [
        page.getByLabel("Arrow keys joystick"),
        page.getByLabel("Open keyboard", { exact: true }),
      ]) {
        await expect(control).toBeInViewport();
        expect.soft((await control.boundingBox())!.y).toBeGreaterThanOrEqual(bounds.y + bounds.height);
      }

      if (mobileFontSize === 14) {
        const bottomGap = () => grid.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
        // The toolbar wraps at 349px but the terminal stays 41 columns wide.
        for (const width of [350, 349, 350]) {
          await page.setViewportSize({ width, height: 844 });
          await expect.poll(() => handle.livePaneCols.at(-1)).toBe(41);
          await handle.pushLiveFrame(menu);
          await expect.poll(bottomGap).toBeLessThanOrEqual(1);
          await expect(page.getByText(/enter to confirm/).first()).toBeInViewport();
        }

        await grid.evaluate((el) => (el.scrollTop = 180));
        await expect(page.getByLabel("Back to live")).toBeVisible();
        await page.setViewportSize({ width: 349, height: 844 });
        await handle.pushLiveFrame(menu);
        await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(180);
      }
    });
  }
});
