import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { pushNotificationToUser, type PushNotification } from "@/lib/push/notify";
import { MAX_REMINDER_ATTEMPTS } from "@/lib/schema/reminder";

const BATCH_SIZE = 50;
// A reminder left in SENDING longer than this is assumed to belong to a process
// that died mid-delivery, and is claimed again.
const STALE_CLAIM_MINUTES = 5;

type Claimed = {
  id: string;
  userId: string;
  title: string;
  body: string | null;
  remindAt: Date;
  attempts: number;
};

/**
 * Atomically claim up to BATCH_SIZE due reminders by flipping them to SENDING.
 * `FOR UPDATE SKIP LOCKED` means overlapping ticks (or a future second instance)
 * never claim the same row, so nothing is delivered twice.
 *
 * The columns are `timestamp without time zone` holding UTC, so compare against
 * `now() AT TIME ZONE 'UTC'` — a bare `now()` would be reinterpreted in whatever
 * zone the database session happens to use.
 */
async function claimDue(): Promise<Claimed[]> {
  return prisma.$queryRaw<Claimed[]>`
    UPDATE reminder
    SET status = 'SENDING',
        attempts = attempts + 1,
        "updatedAt" = now() AT TIME ZONE 'UTC'
    WHERE id IN (
      SELECT id FROM reminder
      WHERE (status = 'PENDING' AND "remindAt" <= now() AT TIME ZONE 'UTC')
         OR (status = 'SENDING'
             AND "updatedAt" < (now() AT TIME ZONE 'UTC') - make_interval(mins => ${STALE_CLAIM_MINUTES}::int))
      ORDER BY "remindAt"
      LIMIT ${BATCH_SIZE}::int
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "userId", title, body, "remindAt", attempts
  `;
}

export type ScanResult = {
  claimed: number;
  /** Delivered: the in-app notification was created and the reminder marked SENT. */
  sent: number;
  /** Failed this time but will be tried again. */
  retried: number;
  /** Failed for the last time. */
  failed: number;
};

/**
 * Deliver every reminder that is due, as an in-app notification (the header bell
 * and, while the app is open, a browser notification). Safe to call on any
 * schedule and from several processes at once. If delivery fails (e.g. the
 * database is briefly unavailable) the reminder returns to PENDING until
 * MAX_REMINDER_ATTEMPTS is reached, then it is marked FAILED.
 *
 * Email is deliberately not part of this: it will return as an opt-in channel.
 */
export async function scanDueReminders(): Promise<ScanResult> {
  const log = logger.child({ function: "scanDueReminders", module: "reminders" });
  const result: ScanResult = { claimed: 0, sent: 0, retried: 0, failed: 0 };

  const due = await claimDue();
  result.claimed = due.length;

  // Notifications created this scan, to push once they're safely committed.
  const delivered: (PushNotification & { userId: string })[] = [];

  for (const reminder of due) {
    try {
      // Guarded on SENDING so a stale-claim reclaim by another process can't be
      // overwritten. The notification is created in the same transaction, and
      // only if this scan actually made the transition, so it can't duplicate.
      const created = await prisma.$transaction(async (tx) => {
        const { count } = await tx.reminder.updateMany({
          where: { id: reminder.id, status: "SENDING" },
          data: { status: "SENT", deliveredAt: new Date() },
        });
        if (count === 0) return null;
        return tx.notification.create({
          data: {
            userId: reminder.userId,
            type: "reminder",
            title: reminder.title,
            body: reminder.body,
          },
        });
      });
      if (created) {
        delivered.push({
          userId: created.userId,
          id: created.id,
          title: created.title,
          body: created.body,
        });
      }
      result.sent++;
    } catch (error) {
      const exhausted = reminder.attempts >= MAX_REMINDER_ATTEMPTS;
      log.error(
        { error, reminderId: reminder.id, attempts: reminder.attempts, exhausted },
        "Failed to deliver reminder",
      );
      await prisma.reminder
        .updateMany({
          where: { id: reminder.id, status: "SENDING" },
          data: { status: exhausted ? "FAILED" : "PENDING" },
        })
        .catch((updateError) =>
          log.error({ error: updateError, reminderId: reminder.id }, "Failed to record delivery failure"),
        );
      if (exhausted) result.failed++;
      else result.retried++;
    }
  }

  // Web push is an extra, best-effort route to the in-app notification (which is
  // already committed). It never throws and can't fail a reminder; it runs after
  // the loop so one slow push service can't hold up delivering the others.
  await Promise.allSettled(delivered.map(({ userId, ...notification }) => pushNotificationToUser(userId, notification)));

  if (result.sent || result.retried || result.failed) log.info(result, "Reminder scan finished");
  return result;
}
