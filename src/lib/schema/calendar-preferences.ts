import { format } from "date-fns";
import * as z from "zod";

// How the Calendar and Today widgets look and behave, per user (stored on
// UserSettings.calendarPreferences). Every field has a default, so a user who has
// never opened Preferences sees exactly what the app did before these existed.

export const WEEK_START_OPTIONS = [
  { value: 1, label: "Monday" },
  { value: 0, label: "Sunday" },
  { value: 6, label: "Saturday" },
] as const;

export const TIME_FORMAT_OPTIONS = [
  { value: "12h", label: "12-hour", example: "3:30 PM" },
  { value: "24h", label: "24-hour", example: "15:30" },
] as const;

export const EVENT_LENGTH_OPTIONS = [15, 30, 45, 60, 90, 120] as const;
export const SNAP_OPTIONS = [5, 10, 15, 30] as const;

const oneOf = <T extends readonly number[]>(values: T) =>
  z.number().refine((n): n is T[number] => values.includes(n), "Not one of the available options");

const fields = {
  weekStartsOn: oneOf(WEEK_START_OPTIONS.map((o) => o.value)),
  timeFormat: z.enum(["12h", "24h"]),
  defaultEventMinutes: oneOf(EVENT_LENGTH_OPTIONS),
  snapMinutes: oneOf(SNAP_OPTIONS),
};

export const calendarPreferencesSchema = z.object(fields);
/** A change to some of the options; whatever isn't mentioned stays as it is. */
export const calendarPreferencesUpdateSchema = z.object(fields).partial().strict();

export type CalendarPreferences = {
  weekStartsOn: 0 | 1 | 6;
  timeFormat: "12h" | "24h";
  defaultEventMinutes: (typeof EVENT_LENGTH_OPTIONS)[number];
  snapMinutes: (typeof SNAP_OPTIONS)[number];
};
export type TimeFormat = CalendarPreferences["timeFormat"];

export const DEFAULT_CALENDAR_PREFERENCES: CalendarPreferences = {
  weekStartsOn: 1, // Monday-first, as the calendar always was
  timeFormat: "12h",
  defaultEventMinutes: 60,
  snapMinutes: 10,
};

/**
 * Stored JSON (possibly null, partial or stale) into complete preferences. Each
 * field is checked on its own, so one bad value falls back to its default without
 * discarding the rest.
 */
export function normalizeCalendarPreferences(raw: unknown): CalendarPreferences {
  const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const result: Record<string, unknown> = { ...DEFAULT_CALENDAR_PREFERENCES };
  for (const [key, schema] of Object.entries(fields)) {
    const parsed = schema.safeParse(stored[key]);
    if (parsed.success) result[key] = parsed.data;
  }
  return result as CalendarPreferences;
}

/* ── time formatting ──────────────────────────────────────────────────────── */

/** "3 PM" / "15:00": the label on an hour line of the Today grid. */
export function formatHourLabel(hour: number, timeFormat: TimeFormat): string {
  const date = new Date(2000, 0, 1, hour); // any date works; only the hour is shown
  return format(date, timeFormat === "24h" ? "HH:mm" : "h a");
}

/** "3:30 PM" / "15:30". */
export function formatClock(date: Date, timeFormat: TimeFormat): string {
  return format(date, timeFormat === "24h" ? "HH:mm" : "h:mm a");
}

/** "3:30pm" / "15:30": the short label on a month-grid event. */
export function formatClockCompact(date: Date, timeFormat: TimeFormat): string {
  return timeFormat === "24h" ? format(date, "HH:mm") : format(date, "h:mma").toLowerCase();
}

/** Mon..Sun header labels, rotated so the chosen day comes first. */
export function weekdayLabels(weekStartsOn: number): string[] {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return [...names.slice(weekStartsOn), ...names.slice(0, weekStartsOn)];
}
