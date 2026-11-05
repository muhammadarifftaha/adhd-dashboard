import { createECDH, randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { countPushSubscriptions, ensureAdmin, seedUser } from "./helpers";

let member: { username: string; email: string; password: string };

// A browser-shaped subscription. The keys must be real (the server checks that
// the public key is a point on P-256), but nothing ever pushes to this endpoint.
function fakeSubscription() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${Date.now()}`,
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.fill("#username", member.username);
  await page.fill("#password", member.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
    timeout: 30_000,
  });
}

// What a real browser can prove here. What the worker *does* with a push or a
// click is covered by tests/integration/service-worker.test.ts: headless Chromium
// refuses notification permission outright, so showNotification can't run in it.
test.describe("web push", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "push@example.com",
      username: "pushme",
      name: "Push Me",
    });
  });

  test("serves the service worker to signed-out visitors, without redirecting or caching it", async ({
    request,
  }) => {
    // No session cookie, and don't follow redirects: if the auth proxy intercepted
    // /sw.js this would be a 307 to the sign-in page, and browsers refuse a
    // service worker script behind a redirect.
    const response = await request.get("/sw.js", { maxRedirects: 0 });

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/javascript");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["content-security-policy"]).toContain("default-src 'self'");
    const body = await response.text();
    expect(body).toContain('addEventListener("push"');
    expect(body).toContain('addEventListener("notificationclick"');
  });

  test("the real service worker registers and activates at the app's scope", async ({ page }) => {
    await page.goto("/auth/sign-in");

    const registration = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      return { scope: new URL(r.scope).pathname, state: r.active?.state, script: r.active?.scriptURL };
    });

    expect(registration.scope).toBe("/");
    expect(["activating", "activated"]).toContain(registration.state);
    expect(registration.script).toMatch(/\/sw\.js$/);
  });

  test("turns push on and off for this device from the sheet", async ({ page }) => {
    // Chromium can't reach Google's push service from a test, so stub only the
    // subscribe call. Everything else is real: the app, the server actions, the
    // database, and the service worker registration.
    const fake = fakeSubscription();
    await page.addInitScript((sub) => {
      class FakeNotification {
        static permission: NotificationPermission = "default";
        static async requestPermission() {
          FakeNotification.permission = "granted";
          return "granted" as const;
        }
        close() {}
      }
      Object.defineProperty(window, "Notification", {
        value: FakeNotification,
        configurable: true,
        writable: true,
      });

      let current: unknown = null;
      PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
        current = {
          endpoint: sub.endpoint,
          options: { applicationServerKey: options?.applicationServerKey ?? null },
          toJSON: () => ({
            endpoint: sub.endpoint,
            expirationTime: null,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          }),
          unsubscribe: async () => {
            current = null;
            return true;
          },
        };
        return current as PushSubscription;
      };
      PushManager.prototype.getSubscription = async () => current as PushSubscription | null;
    }, fake);

    await signIn(page);
    const bell = page.getByRole("button", { name: "Notifications", exact: true });
    await expect(bell).toBeVisible({ timeout: 30_000 });
    await bell.click();
    const sheet = page.getByRole("dialog", { name: "Notifications" });

    // Push is configured on the server and supported here, so push is offered.
    await expect(sheet.getByText("Get alerts even when this tab is closed.")).toBeVisible();
    expect(await countPushSubscriptions(member.email)).toBe(0);

    await sheet.getByRole("button", { name: "Enable" }).click();
    await expect(sheet.getByText(/Push notifications are on for this device/)).toBeVisible();
    await expect.poll(() => countPushSubscriptions(member.email)).toBe(1);

    await sheet.getByRole("button", { name: "Turn off" }).click();
    await expect(sheet.getByText("Get alerts even when this tab is closed.")).toBeVisible();
    await expect.poll(() => countPushSubscriptions(member.email)).toBe(0);
  });
});
