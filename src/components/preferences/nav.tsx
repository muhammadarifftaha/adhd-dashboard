"use client";

import type { ComponentType } from "react";
import { usePathname } from "next/navigation";
import {
  BellIcon,
  CalendarDaysIcon,
  ListTodoIcon,
  SlidersHorizontalIcon,
  SunIcon,
} from "lucide-react";

import { GuardedLink } from "@components/preferences/unsaved-changes";
import { cn } from "@lib/utils";
import {
  PREFERENCE_SECTIONS,
  preferencePath,
  type PreferenceSlug,
} from "@lib/schema/preferences";

const ICONS: Record<PreferenceSlug, ComponentType<{ className?: string }>> = {
  general: SlidersHorizontalIcon,
  tasks: ListTodoIcon,
  calendar: CalendarDaysIcon,
  today: SunIcon,
  reminders: BellIcon,
};

/**
 * The preferences side navigation. A vertical list beside the page on wide screens;
 * on a narrow one it becomes a row above the page.
 */
export function PreferencesNav({ hard = false }: { hard?: boolean }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Preferences" className="md:w-56 md:shrink-0">
      <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
        {PREFERENCE_SECTIONS.map((section) => {
          const href = preferencePath(section.slug);
          const active = pathname === href;
          const Icon = ICONS[section.slug];
          return (
            <li key={section.slug} className="shrink-0 md:shrink">
              {/* In the modal, `replace` rather than push: moving between sections shouldn't
                  pile up history, so closing it (a single step back) always returns to where
                  it was opened. On the full page the links are real page loads (`hard`); see
                  GuardedLink for why. Either way it asks first if anything is unsaved. */}
              <GuardedLink
                replace={!hard}
                hard={hard}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors",
                  active
                    ? "bg-white font-medium shadow-sm dark:bg-neutral-800"
                    : "text-muted-foreground hover:bg-white/60 hover:text-foreground dark:hover:bg-neutral-800/60",
                )}
              >
                <Icon className="size-4 shrink-0" />
                {section.label}
              </GuardedLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
