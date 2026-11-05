import { describe, expect, it } from "vitest";

import {
  getCalendarPreferences,
  saveCalendarPreferences,
} from "@/components/calendar/actions";
import { saveDashboardLayout } from "@/components/dashboard/actions";
import { saveTaskLabels } from "@/components/tasks/actions";
import { snapMinute, snapY } from "@/lib/calendar/day-layout";
import {
  DEFAULT_CALENDAR_PREFERENCES,
  SNAP_OPTIONS,
  formatClock,
  formatClockCompact,
  formatHourLabel,
  normalizeCalendarPreferences,
  weekdayLabels,
} from "@/lib/schema/calendar-preferences";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { setCookieHeader } from "../helpers/next-mock-store";

const cookies = new Map<string, string>();

async function signInAs(username: string) {
  const jar = await signedInUser({ email: `${username}@example.com`, username });
  cookies.set(username, jar.cookie());
  setCookieHeader(jar.cookie());
  return prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
}
const switchTo = (username: string) => setCookieHeader(cookies.get(username) ?? "");

const moved = { lg: [{ i: "tasks", x: 3, y: 4, w: 5, h: 6 }] };
const settingsOf = (id: string) => prisma.userSettings.findUnique({ where: { id } });

describe("calendar preference values", () => {
  it("defaults to what the app always did: Monday-first, 12-hour, 60 minutes, 10-minute snap", () => {
    expect(DEFAULT_CALENDAR_PREFERENCES).toEqual({
      weekStartsOn: 1,
      timeFormat: "12h",
      defaultEventMinutes: 60,
      snapMinutes: 10,
    });
    expect(normalizeCalendarPreferences(null)).toEqual(DEFAULT_CALENDAR_PREFERENCES);
  });

  it("keeps valid stored fields and replaces only the bad ones", () => {
    expect(
      normalizeCalendarPreferences({ weekStartsOn: 0, timeFormat: "24h", defaultEventMinutes: 7, snapMinutes: "x" }),
    ).toEqual({ weekStartsOn: 0, timeFormat: "24h", defaultEventMinutes: 60, snapMinutes: 10 });
    for (const junk of [undefined, 5, "text", [], [1, 2]]) {
      expect(normalizeCalendarPreferences(junk)).toEqual(DEFAULT_CALENDAR_PREFERENCES);
    }
  });

  it("orders the weekday header from the chosen first day", () => {
    expect(weekdayLabels(1)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(weekdayLabels(0)).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
    expect(weekdayLabels(6)).toEqual(["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]);
  });

  it("writes times for a 12-hour or 24-hour clock", () => {
    const afternoon = new Date(2026, 5, 10, 15, 30);
    const morning = new Date(2026, 5, 10, 9, 5);
    expect(formatClock(afternoon, "12h")).toBe("3:30 PM");
    expect(formatClock(afternoon, "24h")).toBe("15:30");
    expect(formatClock(morning, "24h")).toBe("09:05");
    expect(formatClockCompact(afternoon, "12h")).toBe("3:30pm");
    expect(formatClockCompact(afternoon, "24h")).toBe("15:30");
    expect(formatHourLabel(15, "12h")).toBe("3 PM");
    expect(formatHourLabel(15, "24h")).toBe("15:00");
    expect(formatHourLabel(12, "12h")).toBe("12 PM");
  });
});

describe("snapping to the chosen step", () => {
  it("defaults to 10 minutes, as before", () => {
    expect(snapMinute(64)).toBe(60);
    expect(snapMinute(66)).toBe(70);
  });

  it("rounds to the nearest mark of whichever step is chosen", () => {
    expect(snapMinute(64, 5)).toBe(65);
    expect(snapMinute(64, 15)).toBe(60);
    expect(snapMinute(68, 15)).toBe(75);
    expect(snapMinute(44, 30)).toBe(30);
    expect(snapMinute(46, 30)).toBe(60);
  });

  it("never snaps outside the day, for any step", () => {
    for (const step of SNAP_OPTIONS) {
      expect(snapMinute(-20, step)).toBe(0);
      expect(snapMinute(1439, step)).toBeLessThanOrEqual(1439);
      expect(snapMinute(5000, step)).toBe(1439);
    }
  });

  it("snaps a click's pixel offset with the same step (60px per hour = 1px a minute)", () => {
    expect(snapY(64)).toBe(60);
    expect(snapY(64, 5)).toBe(65);
    expect(snapY(64, 30)).toBe(60);
  });

  it("divides the day into whole slots for every step the user can pick", () => {
    for (const step of SNAP_OPTIONS) {
      expect((24 * 60) % step).toBe(0);
      expect(60 % step).toBe(0); // an hour holds a whole number of slots
      expect((60 / step) % 1).toBe(0);
    }
  });
});

describe("saveCalendarPreferences", () => {
  it("saves a change and returns every option", async () => {
    const user = await signInAs("ivy");
    const result = await saveCalendarPreferences({ weekStartsOn: 0 });

    expect(result).toEqual({ preferences: { ...DEFAULT_CALENDAR_PREFERENCES, weekStartsOn: 0 } });
    expect((await settingsOf(user.id))?.calendarPreferences).toEqual({ ...DEFAULT_CALENDAR_PREFERENCES, weekStartsOn: 0 });
    expect(await getCalendarPreferences()).toEqual({ ...DEFAULT_CALENDAR_PREFERENCES, weekStartsOn: 0 });
  });

  it("changes only what it is given, keeping earlier choices", async () => {
    await signInAs("ivy");
    await saveCalendarPreferences({ timeFormat: "24h" });
    await saveCalendarPreferences({ snapMinutes: 30 });
    await saveCalendarPreferences({ defaultEventMinutes: 15, weekStartsOn: 6 });

    expect(await getCalendarPreferences()).toEqual({
      weekStartsOn: 6,
      timeFormat: "24h",
      defaultEventMinutes: 15,
      snapMinutes: 30,
    });
  });

  it("does not lose changes made at the same moment", async () => {
    await signInAs("ivy");
    await Promise.all([
      saveCalendarPreferences({ weekStartsOn: 0 }),
      saveCalendarPreferences({ timeFormat: "24h" }),
      saveCalendarPreferences({ snapMinutes: 15 }),
      saveCalendarPreferences({ defaultEventMinutes: 90 }),
    ]);

    expect(await getCalendarPreferences()).toEqual({
      weekStartsOn: 0,
      timeFormat: "24h",
      defaultEventMinutes: 90,
      snapMinutes: 15,
    });
  });

  it.each([
    [{ weekStartsOn: 3 }],
    [{ weekStartsOn: "1" }],
    [{ timeFormat: "13h" }],
    [{ defaultEventMinutes: 7 }],
    [{ snapMinutes: 0 }],
    [{ snapMinutes: 45 }],
    [{ somethingElse: true }],
    [{ weekStartsOn: 0, snapMinutes: 99 }], // one bad field rejects the whole change
    ["not an object"],
    [null],
  ])("rejects %j and saves nothing", async (input) => {
    const user = await signInAs("ivy");
    expect(await saveCalendarPreferences(input)).toEqual({ error: "That isn't a valid option." });
    expect(await settingsOf(user.id)).toBeNull();
  });

  it("keeps each person's preferences to themselves", async () => {
    await signInAs("ivy");
    await saveCalendarPreferences({ timeFormat: "24h", weekStartsOn: 0 });
    await signInAs("max");
    expect(await getCalendarPreferences()).toEqual(DEFAULT_CALENDAR_PREFERENCES);
    await saveCalendarPreferences({ snapMinutes: 5 });

    switchTo("ivy");
    expect(await getCalendarPreferences()).toEqual({
      ...DEFAULT_CALENDAR_PREFERENCES,
      timeFormat: "24h",
      weekStartsOn: 0,
    });
  });

  it("leaves the dashboard layout and task names alone", async () => {
    const user = await signInAs("ivy");
    const labels = { priority: ["Meh", "Okay", "Big", "Huge"], urgency: ["Later", "Soon", "Tomorrow", "Now"] };
    await saveTaskLabels(labels);
    await saveDashboardLayout(moved);

    await saveCalendarPreferences({ snapMinutes: 15 });

    const settings = await settingsOf(user.id);
    expect(settings?.taskLabels).toEqual(labels);
    expect(settings?.dashboardLayout).not.toBeNull();
  });

  it("returns the defaults, and refuses to save, without a session", async () => {
    setCookieHeader("");
    expect(await getCalendarPreferences()).toEqual(DEFAULT_CALENDAR_PREFERENCES);
    expect(await saveCalendarPreferences({ snapMinutes: 5 })).toEqual({
      error: "You must be signed in to change your preferences.",
    });
  });
});
