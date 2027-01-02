import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { APP_NAME } from "../lib/brand";

import { describe, expect, it, vi } from "vitest";

const swPath = fileURLToPath(new URL("../../sw.js", import.meta.url));
const swSource = readFileSync(swPath, "utf8");

type Handler = (event: unknown) => void;

function loadSw() {
  const handlers = new Map<string, Handler[]>();
  const showNotification = vi.fn();
  const getNotifications = vi.fn().mockResolvedValue([]);
  const matchAll = vi.fn().mockResolvedValue([]);
  const getSubscription = vi.fn().mockResolvedValue({ endpoint: "https://fcm.googleapis.com/fcm/send/x" });
  const self = {
    addEventListener: (type: string, fn: Handler) => {
      const list = handlers.get(type) ?? [];
      list.push(fn);
      handlers.set(type, list);
    },
    skipWaiting: vi.fn(),
    location: { origin: "https://aoe.test" },
    clients: { matchAll, claim: vi.fn(), openWindow: vi.fn() },
    registration: { showNotification, getNotifications, pushManager: { getSubscription } },
  };
  vm.runInNewContext(swSource, { self, URL, APP_NAME, caches: { keys: vi.fn(), delete: vi.fn() } });
  return { handlers, showNotification, getNotifications, matchAll, getSubscription };
}

async function dispatchPush(handlers: Map<string, Handler[]>, payload: unknown) {
  const pending: Promise<unknown>[] = [];
  const event = {
    data: { json: () => payload, text: () => JSON.stringify(payload) },
    waitUntil: (p: Promise<unknown>) => pending.push(Promise.resolve(p)),
  };
  for (const fn of handlers.get("push") ?? []) fn(event);
  await Promise.all(pending);
}

const APPROVAL_TAG = "acp-approval-s1";
const QUESTION_TAG = "acp-question-s1";

describe("service worker push handler (#2491)", () => {
  it("shows a notification for a normal payload and stores tag + seq", async () => {
    const { handlers, showNotification, getNotifications } = loadSw();
    await dispatchPush(handlers, {
      kind: "notify",
      title: "needs approval",
      body: "Bash",
      url: "/sessions/s1/acp",
      tag: APPROVAL_TAG,
      seq: 5,
    });
    expect(showNotification).toHaveBeenCalledTimes(1);
    const [title, options] = showNotification.mock.calls[0];
    expect(title).toBe("needs approval");
    expect(options.tag).toBe(APPROVAL_TAG);
    expect(options.data).toMatchObject({ tag: APPROVAL_TAG, seq: 5, url: "/sessions/s1/acp" });
    expect(getNotifications).not.toHaveBeenCalled();
  });

  // WebKit revokes subscriptions whose pushes show nothing, so Apple endpoints always show.
  it.each<[string, unknown, boolean]>([
    ["an FCM subscription", { endpoint: "https://fcm.googleapis.com/fcm/send/x" }, false],
    ["an Apple subscription", { endpoint: "https://web.push.apple.com/QGuQ" }, true],
    ["no readable subscription", null, true],
  ])("with a focused client and %s", async (_label, sub, shows) => {
    const { handlers, showNotification, matchAll, getSubscription } = loadSw();
    getSubscription.mockResolvedValue(sub);
    const postMessage = vi.fn();
    matchAll.mockResolvedValue([{ visibilityState: "visible", focused: true, postMessage }]);
    const payload = { kind: "notify", title: "t", tag: APPROVAL_TAG, seq: 1 };
    await dispatchPush(handlers, payload);
    expect(showNotification).toHaveBeenCalledTimes(shows ? 1 : 0);
    expect(postMessage.mock.calls).toEqual(shows ? [] : [[{ type: "aoe-push", payload }]]);
  });

  it("closes only notifications older than the clear's seq, for the cleared tag alone", async () => {
    const { handlers, showNotification, getNotifications, matchAll } = loadSw();
    const closes = [vi.fn(), vi.fn(), vi.fn()];
    getNotifications.mockResolvedValue([5, 6, 20].map((seq, i) => ({ data: { seq }, close: closes[i] })));
    await dispatchPush(handlers, { kind: "clear", tag: APPROVAL_TAG, seq: 10 });
    expect(getNotifications).toHaveBeenCalledWith({ tag: APPROVAL_TAG });
    expect(getNotifications).not.toHaveBeenCalledWith({ tag: QUESTION_TAG });
    expect(closes.map((c) => c.mock.calls.length)).toEqual([1, 1, 0]);
    expect(showNotification).not.toHaveBeenCalled();
    expect(matchAll).not.toHaveBeenCalled();
  });

  it("drops a notify older than the last clear but still shows a newer one", async () => {
    const { handlers, showNotification } = loadSw();
    await dispatchPush(handlers, { kind: "clear", tag: APPROVAL_TAG, seq: 10 });
    await dispatchPush(handlers, { kind: "notify", title: "stale", tag: APPROVAL_TAG, seq: 5 });
    expect(showNotification).not.toHaveBeenCalled();

    await dispatchPush(handlers, { kind: "notify", title: "new", tag: APPROVAL_TAG, seq: 11 });
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification.mock.calls[0][1].tag).toBe(APPROVAL_TAG);
  });

  it("on Apple shows a stale notify under its own tag and closes it, so the push is not silent", async () => {
    const { handlers, showNotification, getNotifications, getSubscription } = loadSw();
    getSubscription.mockResolvedValue({ endpoint: "https://web.push.apple.com/QGuQ" });
    const close = vi.fn();
    getNotifications.mockResolvedValue([{ close }]);
    await dispatchPush(handlers, { kind: "notify", title: "new", tag: APPROVAL_TAG, seq: 11 });
    showNotification.mockClear();

    await dispatchPush(handlers, { kind: "notify", title: "stale", tag: APPROVAL_TAG, seq: 5 });
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification.mock.calls[0][1].tag).toBe(`${APPROVAL_TAG}:stale`);
    expect(getNotifications).toHaveBeenLastCalledWith({ tag: `${APPROVAL_TAG}:stale` });
    expect(close).toHaveBeenCalled();
  });

  it("ignores a clear with no tag without throwing or showing", async () => {
    const { handlers, showNotification, getNotifications } = loadSw();
    await dispatchPush(handlers, { kind: "clear", seq: 1 });
    expect(getNotifications).not.toHaveBeenCalled();
    expect(showNotification).not.toHaveBeenCalled();
  });
});

describe("service worker keeps the page (#3795)", () => {
  function page() {
    const kept = new Map<string, Response>();
    const handlers = new Map<string, Handler>();
    const network = vi.fn<(url: string) => Promise<Response>>();
    const pathOf = (key: string | { url: string }) => (typeof key === "string" ? key : new URL(key.url).pathname);
    const cache = {
      put: async (key: string, r: Response) => void kept.set(key, r),
      keys: async () => [...kept.keys()].map((k) => ({ url: `https://aoe.test${k}` })),
      delete: async (key: { url: string }) => kept.delete(pathOf(key)),
    };
    const caches = {
      open: async () => cache,
      match: async (key: string) => kept.get(key)?.clone(),
      keys: async () => ["aoe-page-v1", "old"],
      delete: vi.fn(),
    };
    const self = {
      addEventListener: (type: string, fn: Handler) => void handlers.set(type, fn),
      location: { origin: "https://aoe.test" },
      clients: { claim: vi.fn() },
      skipWaiting: vi.fn(),
    };
    const fetch = (r: string | { url: string }) => network(pathOf(r));
    vm.runInNewContext(swSource, { self, URL, APP_NAME, caches, fetch, setTimeout, Response });
    const get = async (path: string, mode = "no-cors", method = "GET") => {
      let answer: Promise<Response> | undefined;
      const rest: Promise<unknown>[] = [];
      handlers.get("fetch")!({
        request: { url: `https://aoe.test${path}`, mode, method },
        respondWith: (r: Promise<Response>) => (answer = r),
        waitUntil: (p: Promise<unknown>) => rest.push(p),
      });
      const text = await answer?.then((r) => r.text()).catch(() => "FAILED");
      await Promise.allSettled(rest);
      return text;
    };
    return { kept, network, get, handlers, caches };
  }
  const html = (text: string) => new Response(text, { headers: { "content-type": "text/html" } });
  const js = (text: string) => new Response(text, { headers: { "content-type": "text/javascript" } });

  it("opens any page of the dashboard without a connection once it was open", async () => {
    const { get, network } = page();
    network.mockImplementation(async (path) => (path.endsWith(".js") ? js("code") : html("shell")));
    expect(await get("/", "navigate")).toBe("shell");
    expect(await get("/assets/index-abcdefgh.js")).toBe("code");
    network.mockRejectedValue(new TypeError("offline"));
    expect(await get("/session/s1", "navigate")).toBe("shell");
    expect(await get("/assets/index-abcdefgh.js")).toBe("code");
    expect(await get("/assets/never-seen1.js")).toBe("FAILED");
  });

  it("takes the new page when there is a connection, and the kept one when that is slow or broken", async () => {
    vi.useFakeTimers();
    const { get, network } = page();
    network.mockResolvedValueOnce(html("one"));
    await get("/", "navigate");
    network.mockResolvedValueOnce(html("two"));
    expect(await get("/", "navigate")).toBe("two");
    network.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    expect(await get("/", "navigate")).toBe("two");
    let late = (_r: Response) => {};
    network.mockImplementationOnce(() => new Promise((r) => (late = r)));
    const slow = get("/", "navigate");
    await vi.advanceTimersByTimeAsync(3000);
    late(html("three"));
    expect(await slow).toBe("two");
    vi.useRealTimers();
  });

  it("never answers for the API, a token link or a write, and keeps no web page as code", async () => {
    const { get, network, kept, handlers, caches } = page();
    network.mockImplementation(async () => html("sign in"));
    expect(await get("/api/sessions")).toBeUndefined();
    expect(await get("/?token=x", "navigate")).toBeUndefined();
    expect(await get("/", "navigate", "POST")).toBeUndefined();
    await get("/assets/index-abcdefgh.js");
    expect([...kept.keys()]).toEqual([]);
    let done: Promise<unknown> = Promise.resolve();
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
    expect(caches.delete.mock.calls).toEqual([["old"]]);
  });

  it("keeps what the first visit loaded before the worker ran, nothing else", async () => {
    const { network, kept, handlers } = page();
    network.mockImplementation(async (path) => (path === "/" ? html("shell") : js("x")));
    let done: Promise<unknown> = Promise.resolve();
    handlers.get("message")!({
      data: { type: "aoe-keep", paths: ["/assets/index-abcdefgh.js", "/api/sessions"] },
      waitUntil: (p: Promise<unknown>) => (done = p),
    });
    await done;
    expect([...kept.keys()]).toEqual(["/", "/assets/index-abcdefgh.js"]);
  });
});
