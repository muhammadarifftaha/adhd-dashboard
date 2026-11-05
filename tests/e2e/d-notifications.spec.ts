import { expect, test, type Page } from "@playwright/test";

import { countNotifications, ensureAdmin, insertDueReminder, seedUser } from "./helpers";

let member: { username: string; email: string; password: string };

type NativeCall = { title: string; body?: string; tag?: string };

// Headless Chromium can't be granted notification permission from the page, and a
// real native notification can't be observed anyway. So replace the Notification
// constructor with a recorder: this checks that our code asks for permission and
// fires a native notification with the right content, up to the browser boundary.
async function installFakeNotification(page: Page) {
  await page.addInitScript(() => {
    // This spec covers the in-tab path. Push is configured on the E2E server, so
    // hide the Push API, as a browser without it would, to get that path.
    delete (window as unknown as { PushManager?: unknown }).PushManager;
    const calls: unknown[] = [];
    (window as unknown as { __native: unknown[] }).__native = calls;
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static async requestPermission() {
        FakeNotification.permission = "granted";
        return "granted" as const;
      }
      onclick: (() => void) | null = null;
      constructor(title: string, options?: NotificationOptions) {
        calls.push({ title, body: options?.body, tag: options?.tag });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", {
      value: FakeNotification,
      configurable: true,
      writable: true,
    });
  });
}

const nativeCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __native: NativeCall[] }).__native);

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.fill("#username", member.username);
  await page.fill("#password", member.password);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"), {
    timeout: 30_000,
  });
}

test.describe("notifications", () => {
  test.beforeAll(async ({ baseURL }) => {
    await ensureAdmin(baseURL!);
    member = await seedUser(baseURL!, {
      email: "notify@example.com",
      username: "notifyme",
      name: "Notify Me",
    });
  });

  test("a delivered reminder shows in the sheet and fires a browser notification", async ({
    page,
  }) => {
    await installFakeNotification(page);
    await signIn(page);

    // Open the sheet from the bell. It's empty, and offers to enable desktop alerts.
    const bell = page.getByRole("button", { name: "Notifications", exact: true });
    await expect(bell).toBeVisible({ timeout: 30_000 });
    await bell.click();
    const sheet = page.getByRole("dialog", { name: "Notifications" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("No notifications yet")).toBeVisible();

    await sheet.getByRole("button", { name: "Enable" }).click();
    await expect(sheet.getByText("Desktop alerts are on.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    // A reminder comes due; the server's scanner turns it into a notification.
    await insertDueReminder(member.email, "Stretch your legs");
    await expect.poll(() => countNotifications(member.email), { timeout: 20_000 }).toBe(1);

    // The client polls on a timer; a focus event makes it check right now.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    // Native browser notification fired once, with the reminder's content.
    await expect.poll(() => nativeCalls(page), { timeout: 10_000 }).toHaveLength(1);
    expect((await nativeCalls(page))[0]).toMatchObject({ title: "Stretch your legs" });

    // The bell shows the unread count, and the sheet lists the item as unread.
    const unreadBell = page.getByRole("button", { name: "Notifications, 1 unread" });
    await expect(unreadBell).toBeVisible();
    await unreadBell.click();
    const item = sheet.getByRole("button", { name: /Unread: Stretch your legs/ });
    await expect(item).toBeVisible();

    // Reading it clears the unread state.
    await item.click();
    await expect(sheet.getByText("You're all caught up")).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Unread:/ })).toHaveCount(0);

    // Clearing empties the inbox.
    await sheet.getByRole("button", { name: "Clear all" }).click();
    await expect(sheet.getByText("No notifications yet")).toBeVisible();
    // The UI empties optimistically, before the delete has finished on the server.
    await expect.poll(() => countNotifications(member.email)).toBe(0);
  });

  test("does not replay old unread notifications as native pop-ups on load", async ({
    page,
  }) => {
    // Seed an unread notification *before* the page loads.
    await insertDueReminder(member.email, "Already waiting");
    await expect.poll(() => countNotifications(member.email), { timeout: 20_000 }).toBe(1);

    await installFakeNotification(page);
    await signIn(page);
    await expect(
      page.getByRole("button", { name: "Notifications, 1 unread" }),
    ).toBeVisible({ timeout: 30_000 });

    // Even with permission granted, a notification that predates this page load
    // is shown in the badge/sheet only, not re-announced by the browser.
    await page.evaluate(async () => {
      await Notification.requestPermission();
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForTimeout(1500);
    expect(await nativeCalls(page)).toHaveLength(0);
  });
});
