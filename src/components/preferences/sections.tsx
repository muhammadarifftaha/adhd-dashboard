import { notFound } from "next/navigation";

import { getCalendarPreferences } from "@components/calendar/actions";
import {
  AppearanceArea,
  CalendarAreas,
  ClockArea,
  DashboardArea,
  PreferenceAreas,
  ReminderAreas,
  TasksAreas,
  TodayAreas,
} from "@components/preferences/areas";
import { loadTasks } from "@components/tasks/actions";
import {
  findPreferenceSection,
  findPreferenceSectionBySegment,
  type PreferenceSlug,
} from "@lib/schema/preferences";

/**
 * One preferences page: its title and description, then its areas. Shared by the
 * index route (General at /preferences) and the [section] route (all the others),
 * so there is a single place that says what each section contains.
 */
export async function PreferenceSectionPage({ slug }: { slug: PreferenceSlug }) {
  const section = findPreferenceSection(slug)!;

  return (
    <>
      <header>
        <h2 className="text-xl font-semibold">{section.label}</h2>
        <p className="text-sm text-muted-foreground">{section.description}</p>
      </header>

      {slug === "general" && (
        <PreferenceAreas>
          <AppearanceArea />
          <ClockArea preferences={await getCalendarPreferences()} />
          <DashboardArea />
        </PreferenceAreas>
      )}
      {/* Read on the server so the page renders with the user's own names, types and tags. */}
      {slug === "tasks" && <TasksAreas data={await loadTasks()} />}
      {slug === "calendar" && <CalendarAreas preferences={await getCalendarPreferences()} />}
      {slug === "today" && <TodayAreas preferences={await getCalendarPreferences()} />}
      {slug === "reminders" && <ReminderAreas />}
    </>
  );
}

/**
 * The page for a URL segment under /preferences (/preferences/tasks -> Tasks), or a 404
 * for anything else. Used by the full-page route and by the modal that intercepts it,
 * so the two can't disagree about what a URL means.
 */
export async function PreferenceSectionBySegment({ segment }: { segment: string }) {
  const section = findPreferenceSectionBySegment(segment);
  if (!section) notFound();
  return <PreferenceSectionPage slug={section.slug} />;
}
