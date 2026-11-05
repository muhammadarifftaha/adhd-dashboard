import { describe, expect, it } from "vitest";

import { getCalendarPreferences, saveCalendarPreferences } from "@/components/calendar/actions";
import { resetDashboardLayout, saveDashboardLayout } from "@/components/dashboard/actions";
import { saveTaskLabels } from "@/components/tasks/actions";
import { DEFAULT_LAYOUTS, normalizeDashboardLayouts } from "@/lib/schema/dashboard";
import {
  INDEX_PREFERENCE_SLUG,
  PREFERENCE_SECTIONS,
  findPreferenceSection,
  findPreferenceSectionBySegment,
  preferencePath,
} from "@/lib/schema/preferences";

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

describe("resetDashboardLayout", () => {
  it("clears the saved arrangement so the dashboard falls back to the default", async () => {
    const user = await signInAs("ivy");
    expect(await saveDashboardLayout(moved)).toBeUndefined();
    expect((await settingsOf(user.id))?.dashboardLayout).not.toBeNull();

    expect(await resetDashboardLayout()).toBeUndefined();

    const settings = await settingsOf(user.id);
    expect(settings?.dashboardLayout).toBeNull();
    // What the dashboard page does with a null layout:
    const layouts = settings?.dashboardLayout ? normalizeDashboardLayouts(settings.dashboardLayout) : DEFAULT_LAYOUTS;
    expect(layouts).toEqual(DEFAULT_LAYOUTS);
  });

  it("can be saved again afterwards", async () => {
    const user = await signInAs("ivy");
    await saveDashboardLayout(moved);
    await resetDashboardLayout();

    expect(await saveDashboardLayout(moved)).toBeUndefined();
    expect((await settingsOf(user.id))?.dashboardLayout).not.toBeNull();
  });

  it("leaves the user's other settings alone", async () => {
    const user = await signInAs("ivy");
    const labels = { priority: ["Meh", "Okay", "Big", "Huge"], urgency: ["Later", "Soon", "Tomorrow", "Now"] };
    await saveTaskLabels(labels);
    await saveDashboardLayout(moved);

    await resetDashboardLayout();

    const settings = await settingsOf(user.id);
    expect(settings?.taskLabels).toEqual(labels);
    expect(settings?.theme).toBe("system");
    expect(settings?.dashboardLayout).toBeNull();
  });

  it("only resets the caller's own layout", async () => {
    const ivy = await signInAs("ivy");
    await saveDashboardLayout(moved);
    const max = await signInAs("max");
    await saveDashboardLayout(moved);

    await resetDashboardLayout(); // as max

    expect((await settingsOf(max.id))?.dashboardLayout).toBeNull();
    expect((await settingsOf(ivy.id))?.dashboardLayout).not.toBeNull();
    switchTo("ivy");
    expect((await settingsOf(ivy.id))?.dashboardLayout).not.toBeNull();
  });

  it("does nothing, without creating a row, for a user who never rearranged anything", async () => {
    const user = await signInAs("ivy");
    expect(await settingsOf(user.id)).toBeNull();

    expect(await resetDashboardLayout()).toBeUndefined();
    expect(await settingsOf(user.id)).toBeNull();
  });

  it("needs a session", async () => {
    setCookieHeader("");
    expect(await resetDashboardLayout()).toEqual({
      error: "You must be signed in to reset your dashboard.",
    });
  });
});

describe("preference sections", () => {
  it("lists General, Tasks, Calendar, Today and Reminders, in that order", () => {
    expect(PREFERENCE_SECTIONS.map((s) => s.label)).toEqual([
      "General",
      "Tasks",
      "Calendar",
      "Today",
      "Reminders",
    ]);
  });

  it("gives every section a unique, URL-safe slug and a description", () => {
    const slugs = PREFERENCE_SECTIONS.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const section of PREFERENCE_SECTIONS) {
      expect(section.slug).toMatch(/^[a-z]+$/);
      expect(section.description.length).toBeGreaterThan(0);
    }
  });

  it("shows the first section at /preferences itself, so there is nothing to redirect", () => {
    expect(INDEX_PREFERENCE_SLUG).toBe(PREFERENCE_SECTIONS[0].slug);
    expect(findPreferenceSection(INDEX_PREFERENCE_SLUG)).toBeDefined();
    expect(preferencePath(INDEX_PREFERENCE_SLUG)).toBe("/preferences");
  });

  it("gives every other section its own path, and every section a different one", () => {
    expect(preferencePath("tasks")).toBe("/preferences/tasks");
    expect(preferencePath("calendar")).toBe("/preferences/calendar");
    expect(preferencePath("today")).toBe("/preferences/today");
    expect(preferencePath("reminders")).toBe("/preferences/reminders");
    const paths = PREFERENCE_SECTIONS.map((s) => preferencePath(s.slug));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("accepts a URL segment for every section except the index one", () => {
    // /preferences/general must not exist: General is /preferences, one address per page.
    expect(findPreferenceSectionBySegment("general")).toBeUndefined();
    for (const section of PREFERENCE_SECTIONS.slice(1)) {
      expect(findPreferenceSectionBySegment(section.slug)).toBe(section);
    }
    for (const bad of ["", "Tasks", "nonsense", "../account", "tasks/extra"]) {
      expect(findPreferenceSectionBySegment(bad)).toBeUndefined();
    }
  });

  it("finds a section by its slug and rejects anything else", () => {
    expect(findPreferenceSection("tasks")?.label).toBe("Tasks");
    for (const bad of ["", "Tasks", "task", "nonsense", "../account", "tasks/extra"]) {
      expect(findPreferenceSection(bad)).toBeUndefined();
    }
  });
});

describe("resetting the dashboard layout and the calendar options", () => {
  it("is not undone by resetting the dashboard layout", async () => {
    await signInAs("ivy");
    await saveCalendarPreferences({ weekStartsOn: 0 });
    await saveDashboardLayout(moved);

    await resetDashboardLayout();

    expect((await getCalendarPreferences()).weekStartsOn).toBe(0);
  });
});
