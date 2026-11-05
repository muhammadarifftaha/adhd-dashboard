import * as z from "zod";

export const REMINDER_STATUSES = [
  "PENDING",
  "SENDING", // claimed by the scan, delivery in flight
  "SENT", // delivered as an in-app notification
  "CANCELLED",
  "FAILED",
] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];

// A user can't pile up unbounded pending reminders (each one is a future notification).
export const MAX_PENDING_REMINDERS = 100;

// Delivery attempts before a reminder is given up on and marked FAILED.
export const MAX_REMINDER_ATTEMPTS = 3;

// Accepts any string Date.parse can read (the client sends `Date#toISOString()`,
// having already resolved the user's local wall-clock time to an absolute
// instant). Kept as a validated string; the action constructs the Date.
const isoInstant = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "Invalid date/time");

/** What the reminder form submits to `createReminder`. */
export const reminderInputSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  body: z.string().trim().max(2000).optional(),
  remindAt: isoInstant.refine(
    (s) => Date.parse(s) > Date.now(),
    "Reminder time must be in the future",
  ),
});

export type ReminderInput = z.infer<typeof reminderInputSchema>;

/** The serializable shape returned to the client (Dates rendered as ISO strings). */
export type ReminderDTO = {
  id: string;
  title: string;
  body: string | null;
  remindAt: string;
  status: ReminderStatus;
  deliveredAt: string | null;
};
