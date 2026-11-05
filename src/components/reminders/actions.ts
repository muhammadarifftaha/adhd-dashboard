"use server";

import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { Reminder } from "@/generated/prisma/client";
import {
  MAX_PENDING_REMINDERS,
  reminderInputSchema,
  type ReminderDTO,
  type ReminderStatus,
} from "@/lib/schema/reminder";

type ReminderResult = { reminder: ReminderDTO } | { error: string };

// Bounds on how much one listing call can return, so a user with a long history
// can't turn this into an unbounded query.
const HISTORY_LIMIT = 20;

function toDTO(reminder: Reminder): ReminderDTO {
  return {
    id: reminder.id,
    title: reminder.title,
    body: reminder.body,
    remindAt: reminder.remindAt.toISOString(),
    status: reminder.status as ReminderStatus,
    deliveredAt: reminder.deliveredAt?.toISOString() ?? null,
  };
}

/**
 * The signed-in user's standalone reminders (a task's own reminder is managed from
 * the task, so it isn't listed here): all pending ones soonest-first (capped at
 * MAX_PENDING_REMINDERS by create), followed by the most recent finished ones.
 */
export async function listReminders(): Promise<ReminderDTO[]> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return [];

  const userId = session.user.id;
  const [pending, history] = await Promise.all([
    prisma.reminder.findMany({
      where: { userId, taskId: null, status: { in: ["PENDING", "SENDING"] } },
      orderBy: { remindAt: "asc" },
      take: MAX_PENDING_REMINDERS,
    }),
    prisma.reminder.findMany({
      where: { userId, taskId: null, status: { notIn: ["PENDING", "SENDING"] } },
      orderBy: { remindAt: "desc" },
      take: HISTORY_LIMIT,
    }),
  ]);

  return [...pending, ...history].map(toDTO);
}

export async function createReminder(input: unknown): Promise<ReminderResult> {
  const log = logger.child({ function: "createReminder", module: "reminders" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in to add a reminder." };

  // Public Server Action: re-validate so the client form can't be bypassed.
  const parsed = reminderInputSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid reminder." };
  }
  const data = parsed.data;
  const userId = session.user.id;

  try {
    // Count-then-insert must be atomic, or concurrent requests can each see a
    // count under the cap and all insert. A per-user advisory lock (released at
    // commit) serializes one user's creates without blocking anyone else's.
    const reminder = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

      const pendingCount = await tx.reminder.count({
        where: { userId, status: "PENDING" },
      });
      if (pendingCount >= MAX_PENDING_REMINDERS) return null;

      return tx.reminder.create({
        data: {
          userId,
          title: data.title,
          body: data.body || null,
          remindAt: new Date(data.remindAt),
        },
      });
    });

    if (!reminder) {
      return {
        error: `You can have at most ${MAX_PENDING_REMINDERS} pending reminders.`,
      };
    }
    return { reminder: toDTO(reminder) };
  } catch (error) {
    log.error({ error, userId }, "Failed to create reminder");
    return { error: "Could not create the reminder. Please try again." };
  }
}

/**
 * Change the title, time or note of a reminder that hasn't fired yet. Once the
 * scan has claimed it (or it was delivered/cancelled/failed) it is history and
 * can no longer be edited.
 */
export async function updateReminder(id: string, input: unknown): Promise<ReminderResult> {
  const log = logger.child({ function: "updateReminder", module: "reminders" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in to edit a reminder." };

  // Same rules as creating one, including "must be in the future".
  const parsed = reminderInputSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid reminder." };
  }
  const data = parsed.data;
  const userId = session.user.id;

  try {
    // One statement scoped by owner and status: it can't touch someone else's
    // reminder, and it can't race a send that just claimed this one (the scan
    // flips PENDING to SENDING, after which this matches nothing).
    const { count } = await prisma.reminder.updateMany({
      where: { id, userId, status: "PENDING" },
      data: {
        title: data.title,
        // Omitted keeps the existing note; an empty string clears it.
        ...(data.body !== undefined && { body: data.body || null }),
        remindAt: new Date(data.remindAt),
        attempts: 0, // a new time deserves a fresh set of delivery attempts
      },
    });
    if (count === 0) return { error: "Reminder not found or already sent." };

    const reminder = await prisma.reminder.findFirst({ where: { id, userId } });
    if (!reminder) return { error: "Reminder not found or already sent." };
    return { reminder: toDTO(reminder) };
  } catch (error) {
    log.error({ error, userId, id }, "Failed to update reminder");
    return { error: "Could not update the reminder. Please try again." };
  }
}

/**
 * Permanently delete a reminder, whatever its state (this is how history is
 * cleared). One being delivered right now is refused so it can't vanish mid-send.
 */
export async function deleteReminder(id: string): Promise<{ error: string } | undefined> {
  const log = logger.child({ function: "deleteReminder", module: "reminders" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in to delete a reminder." };

  try {
    const { count } = await prisma.reminder.deleteMany({
      where: { id, userId: session.user.id, status: { not: "SENDING" } },
    });
    if (count === 0) return { error: "Reminder not found, or it is being delivered." };
  } catch (error) {
    log.error({ error, userId: session.user.id, id }, "Failed to delete reminder");
    return { error: "Could not delete the reminder. Please try again." };
  }

  return undefined;
}

/** Cancel a still-pending reminder. Sent/failed/cancelled ones are left alone. */
export async function cancelReminder(
  id: string,
): Promise<{ error: string } | undefined> {
  const log = logger.child({ function: "cancelReminder", module: "reminders" });

  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { error: "You must be signed in to cancel a reminder." };

  try {
    // Scoped by userId and status in one statement: it's a no-op (not an error)
    // for someone else's reminder, and it can't race a send that just claimed it.
    const { count } = await prisma.reminder.updateMany({
      where: { id, userId: session.user.id, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    if (count === 0) return { error: "Reminder not found or already sent." };
  } catch (error) {
    log.error({ error, userId: session.user.id, id }, "Failed to cancel reminder");
    return { error: "Could not cancel the reminder. Please try again." };
  }

  return undefined;
}
