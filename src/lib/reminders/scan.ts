import { prisma } from "@/lib/db";
import { sendReminderEmail } from "@/lib/email";
import { logger } from "@/lib/logger";
import { MAX_REMINDER_ATTEMPTS } from "@/lib/schema/reminder";

const BATCH_SIZE = 50;
// A reminder left in SENDING longer than this is assumed to belong to a process
// that died mid-send, and is claimed again.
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
 * never claim the same row, so nothing is sent twice.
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

/** The scheduled time as the user would read it, in their own zone (UTC if unknown). */
function formatWhen(date: Date, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  try {
    return new Intl.DateTimeFormat("en", { ...options, timeZone }).format(date);
  } catch {
    // A bad stored zone id must not stop the reminder from going out.
    return new Intl.DateTimeFormat("en", { ...options, timeZone: "UTC" }).format(date);
  }
}

export type ScanResult = {
  claimed: number;
  sent: number;
  /** Failed this time but will be tried again. */
  retried: number;
  /** Failed for the last time. */
  failed: number;
};

/**
 * Deliver every reminder that is due. Safe to call on any schedule and from
 * several processes at once. A failed send returns the reminder to PENDING until
 * MAX_REMINDER_ATTEMPTS is reached, then it is marked FAILED.
 */
export async function scanDueReminders(): Promise<ScanResult> {
  const log = logger.child({ function: "scanDueReminders", module: "reminders" });
  const result: ScanResult = { claimed: 0, sent: 0, retried: 0, failed: 0 };

  const due = await claimDue();
  result.claimed = due.length;
  if (due.length === 0) return result;

  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(due.map((r) => r.userId))] } },
    select: {
      id: true,
      email: true,
      name: true,
      userSettings: { select: { timezone: true } },
    },
  });
  const userById = new Map(users.map((u) => [u.id, u]));

  for (const reminder of due) {
    try {
      const user = userById.get(reminder.userId);
      if (!user) throw new Error("Reminder owner not found");

      await sendReminderEmail(
        user.email,
        {
          title: reminder.title,
          body: reminder.body,
          whenLabel: formatWhen(reminder.remindAt, user.userSettings?.timezone ?? "UTC"),
        },
        user.name,
      );

      // Guarded on SENDING so a stale-claim reclaim by another process can't be
      // overwritten. The in-app notification is created in the same transaction,
      // and only if this scan actually made the transition, so it can't duplicate.
      await prisma.$transaction(async (tx) => {
        const { count } = await tx.reminder.updateMany({
          where: { id: reminder.id, status: "SENDING" },
          data: { status: "SENT", deliveredAt: new Date() },
        });
        if (count > 0) {
          await tx.notification.create({
            data: {
              userId: reminder.userId,
              type: "reminder",
              title: reminder.title,
              body: reminder.body,
            },
          });
        }
      });
      result.sent++;
    } catch (error) {
      const exhausted = reminder.attempts >= MAX_REMINDER_ATTEMPTS;
      log.error(
        { error, reminderId: reminder.id, attempts: reminder.attempts, exhausted },
        "Failed to deliver reminder",
      );
      await prisma
        .$transaction(async (tx) => {
          const { count } = await tx.reminder.updateMany({
            where: { id: reminder.id, status: "SENDING" },
            data: { status: exhausted ? "FAILED" : "PENDING" },
          });
          // The email never went out, but the in-app inbox still can say so.
          if (exhausted && count > 0) {
            await tx.notification.create({
              data: {
                userId: reminder.userId,
                type: "reminder",
                title: reminder.title,
                body: "Couldn't send the email for this reminder.",
              },
            });
          }
        })
        .catch((updateError) =>
          log.error({ updateError, reminderId: reminder.id }, "Failed to record delivery failure"),
        );
      if (exhausted) result.failed++;
      else result.retried++;
    }
  }

  if (result.sent || result.retried || result.failed) log.info(result, "Reminder scan finished");
  return result;
}
