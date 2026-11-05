"use client";

import { createContext, useContext } from "react";

import {
  DEFAULT_CALENDAR_PREFERENCES,
  type CalendarPreferences,
} from "@lib/schema/calendar-preferences";

// The dashboard's widgets come from a static registry (widgets.tsx), so they can't
// be handed props. The server page reads the user's preferences once and provides
// them here; Calendar, Today and the event dialog read them with the hook.
const CalendarPreferencesContext = createContext<CalendarPreferences>(DEFAULT_CALENDAR_PREFERENCES);

export function CalendarPreferencesProvider({
  value,
  children,
}: {
  value: CalendarPreferences;
  children: React.ReactNode;
}) {
  return (
    <CalendarPreferencesContext.Provider value={value}>{children}</CalendarPreferencesContext.Provider>
  );
}

export const useCalendarPreferences = () => useContext(CalendarPreferencesContext);
