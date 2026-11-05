import { describe, expect, it, vi } from "vitest";

import {
  cancelReminder,
  createReminder,
  deleteReminder,
  listReminders,
  updateReminder,
} from "@/components/reminders/actions";
import { scanDueReminders } from "@/lib/reminders/scan";
import { MAX_PENDING_REMINDERS, MAX_REMINDER_ATTEMPTS } from "@/lib/schema/reminder";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { setCookieHeader } from "../helpers/next-mock-store";
import { sentEmails } from "../helpers/sent-emails";

const HOUR = 60 * 60 * 1000;
const inFuture = (ms = HOUR) => new Date(Date.now() + ms).toISOString();

// Session cookies of the users created in the current test, so a test can act as
// one user, then another, then switch back. (The DB is wiped before every test.)
const cookies = new Map<string, string>();

/** Create + sign in a user and point the mocked next/headers at their session. */
async function signInAs(username: string) {
  const jar = await signedInUser({ email: `${username}@example.com`, username });
  cookies.set(username, jar.cookie());
  setCookieHeader(jar.cookie());
  return prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
}

/** Act as an already-created user again. */
function switchTo(username: string) {
  setCookieHeader(cookies.get(username) ?? "");
}

/** Insert directly, bypassing the action's "must be in the future" rule. */
function insertReminder(
  userId: string,
  data: Partial<{
    title: string;
    body: string | null;
    remindAt: Date;
    status: string;
    attempts: number;
  }> = {},
) {
  return prisma.reminder.create({
    data: {
      userId,
      title: data.title ?? "Call the dentist",
      body: data.body ?? null,
      remindAt: data.remindAt ?? new Date(Date.now() - 60_000),
      status: data.status ?? "PENDING",
      attempts: data.attempts ?? 0,
    },
  });
}

const statusOf = async (id: string) =>
  (await prisma.reminder.findUniqueOrThrow({ where: { id } })).status;

describe("reminder actions", () => {
  describe("createReminder", () => {
    it("creates a pending reminder for the signed-in user", async () => {
      const user = await signInAs("ivy");
      const result = await createReminder({
        title: "  Water the plants ",
        body: "Balcony too",
        remindAt: inFuture(),
      });

      expect("reminder" in result).toBe(true);
      const row = await prisma.reminder.findFirstOrThrow({ where: { userId: user.id } });
      expect(row.title).toBe("Water the plants"); // trimmed
      expect(row.body).toBe("Balcony too");
      expect(row.status).toBe("PENDING");
      expect(row.attempts).toBe(0);
    });

    it("refuses when there is no session", async () => {
      setCookieHeader("");
      const result = await createReminder({ title: "x", remindAt: inFuture() });
      expect(result).toEqual({ error: "You must be signed in to add a reminder." });
    });

    it("rejects a time in the past", async () => {
      await signInAs("ivy");
      const result = await createReminder({
        title: "Too late",
        remindAt: new Date(Date.now() - HOUR).toISOString(),
      });
      expect(result).toEqual({ error: "Reminder time must be in the future" });
      expect(await prisma.reminder.count()).toBe(0);
    });

    it("rejects an empty title and an invalid time", async () => {
      await signInAs("ivy");
      expect(await createReminder({ title: "   ", remindAt: inFuture() })).toEqual({
        error: "Title is required",
      });
      expect(await createReminder({ title: "ok", remindAt: "not-a-date" })).toEqual({
        error: "Invalid date/time",
      });
    });

    it("caps how many reminders a user can have pending", async () => {
      const user = await signInAs("ivy");
      await prisma.reminder.createMany({
        data: Array.from({ length: MAX_PENDING_REMINDERS }, (_, i) => ({
          userId: user.id,
          title: `r${i}`,
          remindAt: new Date(Date.now() + HOUR),
        })),
      });

      const result = await createReminder({ title: "one too many", remindAt: inFuture() });
      expect(result).toEqual({
        error: `You can have at most ${MAX_PENDING_REMINDERS} pending reminders.`,
      });
    });
  });

  describe("createReminder concurrency", () => {
    it("cannot be pushed past the pending cap by parallel requests", async () => {
      const user = await signInAs("ivy");
      await prisma.reminder.createMany({
        data: Array.from({ length: MAX_PENDING_REMINDERS - 1 }, (_, i) => ({
          userId: user.id,
          title: `r${i}`,
          remindAt: new Date(Date.now() + HOUR),
        })),
      });

      // One slot left, forty simultaneous attempts to take it.
      const results = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          createReminder({ title: `race ${i}`, remindAt: inFuture() }),
        ),
      );

      expect(results.filter((r) => "reminder" in r)).toHaveLength(1);
      expect(
        await prisma.reminder.count({ where: { userId: user.id, status: "PENDING" } }),
      ).toBe(MAX_PENDING_REMINDERS);
    });
  });

  describe("listReminders", () => {
    it("returns only the caller's reminders, pending soonest-first then history", async () => {
      const ivy = await signInAs("ivy");
      const max = await signInAs("max");
      await insertReminder(max.id, { title: "not yours", remindAt: new Date(Date.now() + HOUR) });

      await insertReminder(ivy.id, { title: "later", remindAt: new Date(Date.now() + 3 * HOUR) });
      await insertReminder(ivy.id, { title: "sooner", remindAt: new Date(Date.now() + HOUR) });
      await insertReminder(ivy.id, { title: "done", status: "SENT" });

      switchTo("ivy");
      const list = await listReminders();
      expect(list.map((r) => r.title)).toEqual(["sooner", "later", "done"]);
    });

    it("returns nothing without a session", async () => {
      setCookieHeader("");
      expect(await listReminders()).toEqual([]);
    });
  });

  describe("cancelReminder", () => {
    it("cancels the caller's pending reminder", async () => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { remindAt: new Date(Date.now() + HOUR) });

      expect(await cancelReminder(reminder.id)).toBeUndefined();
      expect(await statusOf(reminder.id)).toBe("CANCELLED");
    });

    it("cannot cancel someone else's reminder", async () => {
      const owner = await signInAs("ivy");
      const reminder = await insertReminder(owner.id, { remindAt: new Date(Date.now() + HOUR) });

      await signInAs("max"); // now acting as a different user
      expect(await cancelReminder(reminder.id)).toEqual({
        error: "Reminder not found or already sent.",
      });
      expect(await statusOf(reminder.id)).toBe("PENDING");
    });

    it("leaves an already-sent reminder alone", async () => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { status: "SENT" });

      expect(await cancelReminder(reminder.id)).toEqual({
        error: "Reminder not found or already sent.",
      });
      expect(await statusOf(reminder.id)).toBe("SENT");
    });
  });

  describe("updateReminder", () => {
    it("changes the title and time of the caller's pending reminder", async () => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, {
        body: "keep me",
        attempts: 2,
        remindAt: new Date(Date.now() + HOUR),
      });
      const later = inFuture(5 * HOUR);

      const result = await updateReminder(reminder.id, { title: "  New title ", remindAt: later });

      expect(result).toMatchObject({ reminder: { id: reminder.id, title: "New title", remindAt: later } });
      const row = await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } });
      expect(row.title).toBe("New title");
      expect(row.remindAt.toISOString()).toBe(later);
      expect(row.body).toBe("keep me"); // not supplied, so untouched
      expect(row.attempts).toBe(0); // a new time gets a fresh set of attempts
      expect(row.status).toBe("PENDING");
    });

    it("applies the same validation as create", async () => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { remindAt: new Date(Date.now() + HOUR) });

      expect(await updateReminder(reminder.id, { title: " ", remindAt: inFuture() })).toEqual({
        error: "Title is required",
      });
      expect(
        await updateReminder(reminder.id, { title: "x", remindAt: new Date(Date.now() - HOUR).toISOString() }),
      ).toEqual({ error: "Reminder time must be in the future" });
      expect((await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } })).title).toBe(
        "Call the dentist",
      );
    });

    it("cannot edit someone else's reminder", async () => {
      const owner = await signInAs("ivy");
      const reminder = await insertReminder(owner.id, { remindAt: new Date(Date.now() + HOUR) });

      await signInAs("max");
      expect(await updateReminder(reminder.id, { title: "hijacked", remindAt: inFuture() })).toEqual({
        error: "Reminder not found or already sent.",
      });
      expect((await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } })).title).toBe(
        "Call the dentist",
      );
    });

    it.each(["SENDING", "SENT", "CANCELLED", "FAILED"])("will not edit a %s reminder", async (status) => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { status });

      expect(await updateReminder(reminder.id, { title: "late edit", remindAt: inFuture() })).toEqual({
        error: "Reminder not found or already sent.",
      });
      expect(await statusOf(reminder.id)).toBe(status);
    });

    it("returns an error without a session", async () => {
      setCookieHeader("");
      expect(await updateReminder("nope", { title: "x", remindAt: inFuture() })).toEqual({
        error: "You must be signed in to edit a reminder.",
      });
    });
  });

  describe("deleteReminder", () => {
    it.each(["PENDING", "SENT", "CANCELLED", "FAILED"])("deletes the caller's %s reminder", async (status) => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { status });

      expect(await deleteReminder(reminder.id)).toBeUndefined();
      expect(await prisma.reminder.count({ where: { id: reminder.id } })).toBe(0);
    });

    it("refuses to delete a reminder that is being delivered", async () => {
      const user = await signInAs("ivy");
      const reminder = await insertReminder(user.id, { status: "SENDING" });

      expect(await deleteReminder(reminder.id)).toEqual({
        error: "Reminder not found, or it is being delivered.",
      });
      expect(await statusOf(reminder.id)).toBe("SENDING");
    });

    it("cannot delete someone else's reminder", async () => {
      const owner = await signInAs("ivy");
      const reminder = await insertReminder(owner.id);

      await signInAs("max");
      expect((await deleteReminder(reminder.id))?.error).toBeTruthy();
      expect(await prisma.reminder.count({ where: { id: reminder.id } })).toBe(1);
    });

    it("returns an error without a session", async () => {
      setCookieHeader("");
      expect(await deleteReminder("nope")).toEqual({
        error: "You must be signed in to delete a reminder.",
      });
    });
  });
});

describe("scanDueReminders", () => {
  it("delivers a due reminder as an in-app notification and marks it SENT", async () => {
    const user = await signInAs("ivy");
    const reminder = await insertReminder(user.id, { title: "Stand up", body: "Stretch" });

    const result = await scanDueReminders();

    expect(result).toEqual({ claimed: 1, sent: 1, retried: 0, failed: 0 });
    const row = await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } });
    expect(row.status).toBe("SENT");
    expect(row.deliveredAt).not.toBeNull();
    expect(row.attempts).toBe(1);

    const notifications = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      type: "reminder",
      title: "Stand up",
      body: "Stretch",
      readAt: null,
    });
  });

  it("does not send any email: email is not a reminder channel", async () => {
    const user = await signInAs("ivy");
    await insertReminder(user.id);

    await scanDueReminders();

    expect(sentEmails().filter((e) => e.kind === "reminder")).toHaveLength(0);
  });

  it("ignores reminders that are not due or not pending", async () => {
    const user = await signInAs("ivy");
    await insertReminder(user.id, { title: "future", remindAt: new Date(Date.now() + HOUR) });
    await insertReminder(user.id, { title: "cancelled", status: "CANCELLED" });
    await insertReminder(user.id, { title: "already sent", status: "SENT" });

    expect(await scanDueReminders()).toEqual({ claimed: 0, sent: 0, retried: 0, failed: 0 });
    expect(await prisma.notification.count()).toBe(0);
  });

  it("never delivers the same reminder twice when scans overlap", async () => {
    const user = await signInAs("ivy");
    await insertReminder(user.id, { title: "once only" });

    const results = await Promise.all([scanDueReminders(), scanDueReminders(), scanDueReminders()]);

    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(1);
  });

  it("returns a failed delivery to PENDING, then gives up with FAILED after the last attempt", async () => {
    const user = await signInAs("ivy");
    const reminder = await insertReminder(user.id);
    // Make only the delivery transaction fail (as if the database blipped).
    const spy = vi.spyOn(prisma, "$transaction");

    try {
      for (let attempt = 1; attempt < MAX_REMINDER_ATTEMPTS; attempt++) {
        spy.mockRejectedValueOnce(new Error("db blip"));
        expect(await scanDueReminders()).toMatchObject({ retried: 1, failed: 0 });
        const row = await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } });
        expect(row).toMatchObject({ status: "PENDING", attempts: attempt });
      }

      spy.mockRejectedValueOnce(new Error("db blip"));
      expect(await scanDueReminders()).toMatchObject({ retried: 0, failed: 1 });
      const row = await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } });
      expect(row).toMatchObject({ status: "FAILED", attempts: MAX_REMINDER_ATTEMPTS });

      // A FAILED reminder is final: further scans leave it alone, and nothing was delivered.
      expect(await scanDueReminders()).toMatchObject({ claimed: 0 });
      expect(await prisma.notification.count()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("recovers a reminder stuck in SENDING from a crashed process, but not a fresh claim", async () => {
    const user = await signInAs("ivy");
    const stale = await insertReminder(user.id, { title: "stale", status: "SENDING", attempts: 1 });
    const fresh = await insertReminder(user.id, { title: "fresh", status: "SENDING", attempts: 1 });
    // `updatedAt` is managed by Prisma, so age the stale one with raw SQL.
    await prisma.$executeRaw`
      UPDATE reminder SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '10 minutes'
      WHERE id = ${stale.id}`;

    const result = await scanDueReminders();

    expect(result).toMatchObject({ claimed: 1, sent: 1 });
    expect(await statusOf(stale.id)).toBe("SENT");
    expect(await statusOf(fresh.id)).toBe("SENDING");
  });
});
