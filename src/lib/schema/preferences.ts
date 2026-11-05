// The pages of the preferences area, in the order the side navigation lists them.
// Kept in one pure module so the navigation, the route (which validates the URL's
// section) and the tests all agree on what exists.

export const PREFERENCE_SECTIONS = [
  {
    slug: "general",
    label: "General",
    description: "Appearance, clock format and your dashboard.",
  },
  {
    slug: "tasks",
    label: "Tasks",
    description: "Label your priority and urgency levels, and manage types and tags.",
  },
  {
    slug: "calendar",
    label: "Calendar",
    description: "How the month calendar and new events behave.",
  },
  {
    slug: "today",
    label: "Today",
    description: "The day view's time grid.",
  },
  {
    slug: "reminders",
    label: "Reminders",
    description: "How reminders reach you.",
  },
] as const;

export type PreferenceSlug = (typeof PREFERENCE_SECTIONS)[number]["slug"];

/**
 * The section shown at /preferences itself. It has no URL segment of its own, so
 * there is one address per page and nothing to redirect.
 */
export const INDEX_PREFERENCE_SLUG: PreferenceSlug = "general";

export const preferencePath = (slug: PreferenceSlug) =>
  slug === INDEX_PREFERENCE_SLUG ? "/preferences" : `/preferences/${slug}`;

/** The section with this slug, or undefined if there isn't one. */
export function findPreferenceSection(slug: string) {
  return PREFERENCE_SECTIONS.find((section) => section.slug === slug);
}

/**
 * The section for a URL segment under /preferences (/preferences/tasks -> "tasks").
 * The index section lives at /preferences, so its slug is not a valid segment.
 */
export function findPreferenceSectionBySegment(segment: string) {
  const section = findPreferenceSection(segment);
  return section && section.slug !== INDEX_PREFERENCE_SLUG ? section : undefined;
}
