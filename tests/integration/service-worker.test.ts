import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { describe, expect, it, vi } from "vitest";

// Runs the real public/sw.js in a Node VM against a fake service-worker scope, so
// every branch is testable (headless Chromium can't show notifications, and a
// click can't be simulated at all).
const source = readFileSync(path.join(process.cwd(), "public/sw.js"), "utf8");
const ORIGIN = "https://app.example.com";

type Waitable = { waitUntil: (promise: Promise<unknown>) => void };
type Shown = { title: string; options: Record<string, unknown> };
type FakeClient = { url: string; focus: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> };

const fakeClient = (url: string): FakeClient => ({
  url,
  focus: vi.fn(async () => undefined),
  postMessage: vi.fn(),
});

function loadWorker(clientList: FakeClient[] = []) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: Shown[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      handlers[type] = handler;
    },
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll: vi.fn(async () => clientList),
      openWindow: vi.fn(async () => undefined),
    },
    registration: {
      showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      }),
    },
  };
  vm.runInNewContext(source, { self, URL });
  return { handlers, self, shown };
}

/** Fire a handler the way the browser does, and wait for whatever it passed to waitUntil. */
async function dispatch(handler: (event: unknown) => void, event: object = {}) {
  const pending: Promise<unknown>[] = [];
  const waitable: Waitable = { waitUntil: (p) => void pending.push(p) };
  handler({ ...event, ...waitable });
  await Promise.all(pending);
  return pending.length; // how many things it asked the browser to keep it alive for
}

const pushWith = (raw: string | null) => ({
  data: raw === null ? null : { json: () => JSON.parse(raw) },
});

describe("service worker: lifecycle", () => {
  it("takes control straight away instead of waiting for tabs to close", async () => {
    const { handlers, self } = loadWorker();
    handlers.install({});
    expect(self.skipWaiting).toHaveBeenCalledOnce();

    await dispatch(handlers.activate);
    expect(self.clients.claim).toHaveBeenCalledOnce();
  });
});

describe("service worker: push", () => {
  it("shows the pushed title and body, tagged with the notification id", async () => {
    const { handlers, shown } = loadWorker();
    const payload = { id: "n-1", title: "Call the dentist", body: "Ask about Tuesday", url: "/?notifications=1" };

    expect(await dispatch(handlers.push, pushWith(JSON.stringify(payload)))).toBe(1);

    expect(shown).toEqual([
      {
        title: "Call the dentist",
        options: { body: "Ask about Tuesday", tag: "n-1", data: { url: "/?notifications=1" } },
      },
    ]);
  });

  it("omits the body and tag when the payload has none", async () => {
    const { handlers, shown } = loadWorker();
    await dispatch(handlers.push, pushWith(JSON.stringify({ title: "Just a title" })));
    expect(shown[0].title).toBe("Just a title");
    expect(shown[0].options.body).toBeUndefined();
    expect(shown[0].options.tag).toBeUndefined();
  });

  it.each([
    ["invalid JSON", "this is not json"],
    ["an empty object", "{}"],
    ["a payload with no title", JSON.stringify({ body: "orphan body", id: "x" })],
    ["a non-string title", JSON.stringify({ title: 42 })],
    ["an empty title", JSON.stringify({ title: "" })],
  ])("still shows a generic notification for %s (every push must be visible)", async (_label, raw) => {
    const { handlers, shown } = loadWorker();
    expect(await dispatch(handlers.push, pushWith(raw))).toBe(1);
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe("Reminder");
  });

  it("still shows a generic notification for a push with no data at all", async () => {
    const { handlers, shown } = loadWorker();
    await dispatch(handlers.push, pushWith(null));
    expect(shown.map((n) => n.title)).toEqual(["Reminder"]);
  });

  it("ignores fields of the wrong type instead of passing them on", async () => {
    const { handlers, shown } = loadWorker();
    await dispatch(handlers.push, pushWith(JSON.stringify({ title: "T", body: { x: 1 }, id: 7, url: 5 })));
    expect(shown[0].options).toEqual({ body: undefined, tag: undefined, data: { url: "/" } });
  });

  it.each([
    ["an in-app path", "/?notifications=1", "/?notifications=1"],
    ["another in-app path", "/account", "/account"],
    ["an absolute URL on another site", "https://evil.example.com/phish", "/"],
    ["a protocol-relative URL", "//evil.example.com/phish", "/"],
    ["a javascript: URL", "javascript:alert(1)", "/"],
    ["a data: URL", "data:text/html,<script>alert(1)</script>", "/"],
    ["no URL", undefined, "/"],
  ])("only keeps click targets inside the app: %s", async (_label, url, expected) => {
    const { handlers, shown } = loadWorker();
    await dispatch(handlers.push, pushWith(JSON.stringify({ title: "T", url })));
    expect(shown[0].options.data).toEqual({ url: expected });
  });
});

describe("service worker: notification click", () => {
  const clickEvent = (data?: unknown) => ({
    notification: { close: vi.fn(), data },
  });

  it("closes the notification", async () => {
    const { handlers } = loadWorker();
    const event = clickEvent({ url: "/" });
    await dispatch(handlers.notificationclick, event);
    expect(event.notification.close).toHaveBeenCalledOnce();
  });

  it("focuses an open app window and tells it to show the notifications, without opening another", async () => {
    const open = fakeClient(`${ORIGIN}/account`);
    const { handlers, self } = loadWorker([open]);

    await dispatch(handlers.notificationclick, clickEvent({ url: "/?notifications=1" }));

    expect(open.focus).toHaveBeenCalledOnce();
    expect(open.postMessage).toHaveBeenCalledWith({ type: "open-notifications" });
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it("opens the app at the notification's URL when no window is open", async () => {
    const { handlers, self } = loadWorker([]);
    await dispatch(handlers.notificationclick, clickEvent({ url: "/?notifications=1" }));
    expect(self.clients.openWindow).toHaveBeenCalledWith("/?notifications=1");
  });

  it("ignores windows on other origins", async () => {
    const stranger = fakeClient("https://other.example.com/");
    const { handlers, self } = loadWorker([stranger]);

    await dispatch(handlers.notificationclick, clickEvent({ url: "/" }));

    expect(stranger.focus).not.toHaveBeenCalled();
    expect(stranger.postMessage).not.toHaveBeenCalled();
    expect(self.clients.openWindow).toHaveBeenCalledWith("/");
  });

  it("falls back to the home page when the stored URL is missing or unsafe", async () => {
    for (const data of [undefined, {}, { url: "https://evil.example.com" }, { url: "//evil.example.com" }]) {
      const { handlers, self } = loadWorker([]);
      await dispatch(handlers.notificationclick, clickEvent(data));
      expect(self.clients.openWindow).toHaveBeenCalledWith("/");
    }
  });
});
