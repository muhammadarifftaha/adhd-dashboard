import { describe, expect, it, vi } from "vitest";

import {
  clearNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/components/notifications/actions";
import * as email from "@/lib/email";
import { scanDueReminders } from "@/lib/reminders/scan";
import { NOTIFICATION_LIST_LIMIT } from "@/lib/schema/notification";
import { MAX_REMINDER_ATTEMPTS } from "@/lib/schema/reminder";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { setCookieHeader } from "../helpers/next-mock-store";

const cookies = new Map<string, string>();

/** Create + sign in a user and point the mocked next/headers at their session. */
async function signInAs(username: string) {
  const jar = await signedInUser({ email: `${username}@example.com`, username });
  cookies.set(username, jar.cookie());
  setCookieHeader(jar.cookie());
  return prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
}

const switchTo = (username: string) => setCookieHeader(cookies.get(username) ?? "");

function notify(userId: string, data: Partial<{ title: string; readAt: Date | null; createdAt: Date }> = {}) {
  return prisma.notification.create({
    data: {
      userId,
      type: "reminder",
      title: data.title ?? "Stand up",
      readAt: data.readAt ?? null,
      ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    },
  });
}

const isRead = async (id: string) =>
  (await prisma.notification.findUniqueOrThrow({ where: { id } })).readAt !== null;

describe("notification actions", () => {
  describe("listNotifications", () => {
    it("returns only the caller's notifications, newest first, with the unread count", async () => {
      const ivy = await signInAs("ivy");
      const max = await signInAs("max");
      await notify(max.id, { title: "not yours" });

      await notify(ivy.id, { title: "oldest", createdAt: new Date(Date.now() - 3000) });
      await notify(ivy.id, { title: "middle", createdAt: new Date(Date.now() - 2000), readAt: new Date() });
      await notify(ivy.id, { title: "newest", createdAt: new Date(Date.now() - 1000) });

      switchTo("ivy");
      const { items, unreadCount } = await listNotifications();
      expect(items.map((n) => n.title)).toEqual(["newest", "middle", "oldest"]);
      expect(unreadCount).toBe(2);
    });

    it("caps the list but still reports the true unread total", async () => {
      const user = await signInAs("ivy");
      await prisma.notification.createMany({
        data: Array.from({ length: NOTIFICATION_LIST_LIMIT + 10 }, (_, i) => ({
          userId: user.id,
          type: "reminder",
          title: `n${i}`,
        })),
      });

      const { items, unreadCount } = await listNotifications();
      expect(items).toHaveLength(NOTIFICATION_LIST_LIMIT);
      expect(unreadCount).toBe(NOTIFICATION_LIST_LIMIT + 10);
    });

    it("returns nothing without a session", async () => {
      setCookieHeader("");
      expect(await listNotifications()).toEqual({ items: [], unreadCount: 0 });
    });
  });

  describe("markNotificationRead", () => {
    it("marks the caller's notification read", async () => {
      const user = await signInAs("ivy");
      const n = await notify(user.id);

      expect(await markNotificationRead(n.id)).toBeUndefined();
      expect(await isRead(n.id)).toBe(true);
    });

    it("cannot mark someone else's notification read", async () => {
      const owner = await signInAs("ivy");
      const n = await notify(owner.id);

      await signInAs("max"); // now acting as a different user
      await markNotificationRead(n.id);
      expect(await isRead(n.id)).toBe(false);
    });

    it("refuses without a session", async () => {
      setCookieHeader("");
      expect(await markNotificationRead("whatever")).toEqual({ error: "You must be signed in." });
    });
  });

  describe("markAllNotificationsRead", () => {
    it("marks all of the caller's notifications read and leaves other users' alone", async () => {
      const ivy = await signInAs("ivy");
      const max = await signInAs("max");
      const theirs = await notify(max.id);
      const a = await notify(ivy.id);
      const b = await notify(ivy.id);

      switchTo("ivy");
      expect(await markAllNotificationsRead()).toBeUndefined();

      expect(await isRead(a.id)).toBe(true);
      expect(await isRead(b.id)).toBe(true);
      expect(await isRead(theirs.id)).toBe(false);
    });
  });

  describe("clearNotifications", () => {
    it("deletes only the caller's notifications", async () => {
      const ivy = await signInAs("ivy");
      const max = await signInAs("max");
      await notify(max.id);
      await notify(ivy.id);
      await notify(ivy.id);

      switchTo("ivy");
      expect(await clearNotifications()).toBeUndefined();

      expect(await prisma.notification.count({ where: { userId: ivy.id } })).toBe(0);
      expect(await prisma.notification.count({ where: { userId: max.id } })).toBe(1);
    });
  });
});

describe("reminder scan creates notifications", () => {
  const dueReminder = (userId: string, title = "Call the dentist", body: string | null = "Ask about Tuesday") =>
    prisma.reminder.create({
      data: { userId, title, body, remindAt: new Date(Date.now() - 60_000) },
    });

  it("creates one unread notification for the owner when a reminder is delivered", async () => {
    const user = await signInAs("ivy");
    await dueReminder(user.id);

    await scanDueReminders();

    const rows = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "reminder",
      title: "Call the dentist",
      body: "Ask about Tuesday",
      readAt: null,
    });
  });

  it("does not duplicate the notification when scans overlap", async () => {
    const user = await signInAs("ivy");
    await dueReminder(user.id);

    await Promise.all([scanDueReminders(), scanDueReminders(), scanDueReminders()]);

    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(1);
  });

  it("creates nothing while a failed send is still going to be retried", async () => {
    const user = await signInAs("ivy");
    await dueReminder(user.id);
    const spy = vi.spyOn(email, "sendReminderEmail").mockRejectedValue(new Error("smtp down"));
    try {
      await scanDueReminders(); // attempt 1 of MAX → back to PENDING
    } finally {
      spy.mockRestore();
    }

    expect(await prisma.notification.count()).toBe(0);
  });

  it("notifies once, saying the email failed, when the last attempt fails", async () => {
    const user = await signInAs("ivy");
    await prisma.reminder.create({
      data: {
        userId: user.id,
        title: "Pay rent",
        remindAt: new Date(Date.now() - 60_000),
        attempts: MAX_REMINDER_ATTEMPTS - 1, // the next scan is the last attempt
      },
    });
    const spy = vi.spyOn(email, "sendReminderEmail").mockRejectedValue(new Error("smtp down"));
    try {
      await scanDueReminders();
    } finally {
      spy.mockRestore();
    }

    const rows = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Pay rent",
      body: "Couldn't send the email for this reminder.",
    });
  });
});
