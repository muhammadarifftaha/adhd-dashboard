"use client";

import { useState, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { BellRingIcon, Loader2Icon, ShareIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Label } from "@components/ui/label";
import { RadioGroup, RadioGroupItem } from "@components/ui/radio-group";
import { resetDashboardLayout } from "@components/dashboard/actions";
import { PreferenceArea } from "@components/preferences/preference-area";
import { ScaleLabels } from "@components/tasks/scale-labels";
import { NameManager } from "@components/tasks/name-manager";
import { saveCalendarPreferences } from "@components/calendar/actions";
import { OptionSelect } from "@components/tasks/option-select";
import {
  getPermission,
  getServerPermission,
  notifyPermissionChanged,
  subscribePermission,
} from "@hooks/browser-permission";
import { usePreferencesRefresh } from "@hooks/use-preferences-refresh";
import { useWebPush } from "@hooks/use-web-push";
import {
  EVENT_LENGTH_OPTIONS,
  SNAP_OPTIONS,
  TIME_FORMAT_OPTIONS,
  WEEK_START_OPTIONS,
  type CalendarPreferences,
} from "@lib/schema/calendar-preferences";
import type { TaskData } from "@lib/schema/task";

// Every preferences page is built the same way: a stack of titled areas. Each area is
// a heading, a line saying what it's for, and its controls, with a rule between one
// area and the next. No cards.

/** The stack of areas that makes up one preferences page. */
export function PreferenceAreas({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-6">{children}</div>;
}

/** A single-choice option in a radio group: a name, and a line under it. */
function RadioChoice({ value, label, hint }: { value: string; label: string; hint: string }) {
  return (
    <Label className="items-start gap-2 font-normal">
      <RadioGroupItem value={value} className="mt-0.5" />
      <span className="flex flex-col">
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </Label>
  );
}

const noopSubscribe = () => () => {};

/* ── General ──────────────────────────────────────────────────────────────── */

const THEMES = [
  { value: "system", label: "System", hint: "Match your device" },
  { value: "light", label: "Light", hint: "Always light" },
  { value: "dark", label: "Dark", hint: "Always dark" },
] as const;

export function AppearanceArea() {
  const { theme, setTheme } = useTheme();
  // The stored theme isn't known until the browser has hydrated, so show nothing
  // selected until then rather than flash the wrong one.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  return (
    <PreferenceArea
      title="Appearance"
      description="Choose how the app looks. This is remembered on this device."
    >
      <RadioGroup
        value={mounted ? (theme ?? "system") : ""}
        onValueChange={(value) => setTheme(String(value))}
        aria-label="Theme"
        className="gap-3"
      >
        {THEMES.map((option) => (
          <RadioChoice key={option.value} {...option} />
        ))}
      </RadioGroup>
    </PreferenceArea>
  );
}

export function ClockArea({ preferences: initial }: { preferences: CalendarPreferences }) {
  const [preferences, update] = useCalendarPreferenceSaver(initial);

  return (
    <PreferenceArea title="Clock" description="How times are written in the Calendar and the Today view.">
      <RadioGroup
        value={preferences.timeFormat}
        onValueChange={(value) => void update({ timeFormat: value as CalendarPreferences["timeFormat"] })}
        aria-label="Time format"
        className="gap-3"
      >
        {TIME_FORMAT_OPTIONS.map((option) => (
          <RadioChoice
            key={option.value}
            value={option.value}
            label={option.label}
            hint={`For example ${option.example}`}
          />
        ))}
      </RadioGroup>
    </PreferenceArea>
  );
}

export function DashboardArea() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = usePreferencesRefresh();

  const reset = async () => {
    setBusy(true);
    try {
      const result = await resetDashboardLayout();
      if (result?.error) toast.error(result.error);
      else {
        toast.success("Dashboard layout reset.");
        await refresh(); // the dashboard behind this re-reads its layout
      }
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <PreferenceArea
      title="Dashboard"
      description="Put every widget back where it started. Your tasks, reminders and events are not affected."
    >
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Reset the layout?</span>
          <Button type="button" size="sm" variant="destructive" onClick={() => void reset()} disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" />}
            Yes, reset
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
            Reset dashboard layout
          </Button>
        </div>
      )}
    </PreferenceArea>
  );
}

/* ── Tasks ────────────────────────────────────────────────────────────────── */

/** Priority, Urgency, Types and Tags, each its own area. */
export function TasksAreas({ data }: { data: TaskData }) {
  // The data comes from the server page, so a change is reflected by re-rendering it
  // (and the Tasks widget behind this is told to reload).
  const refresh = usePreferencesRefresh();

  return (
    <PreferenceAreas>
      <ScaleLabels
        scale="priority"
        title="Priority"
        description="How much a task matters. Give each level a label, from lowest to highest."
        labels={data.labels.priority}
        onChanged={refresh}
      />
      <ScaleLabels
        scale="urgency"
        title="Urgency"
        description="How soon a task needs doing. Give each level a label, from lowest to highest."
        labels={data.labels.urgency}
        onChanged={refresh}
      />
      <PreferenceArea
        title="Types"
        description="One category per task, such as Work or Home. Add the ones you need, edit them, or delete the ones you no longer use. A task's own form can add one too."
      >
        <NameManager kind="type" items={data.types} onChanged={refresh} bare />
      </PreferenceArea>
      <PreferenceArea
        title="Tags"
        description="Labels you can put several of on a task. Add the ones you need, edit them, or delete the ones you no longer use. A task's own form can add one too."
      >
        <NameManager kind="tag" items={data.tags} onChanged={refresh} bare />
      </PreferenceArea>
    </PreferenceAreas>
  );
}

/* ── Calendar and Today ───────────────────────────────────────────────────── */

// Each change is saved as soon as it's made. It shows immediately, and goes back
// if the server refuses it.
function useCalendarPreferenceSaver(initial: CalendarPreferences) {
  const [preferences, setPreferences] = useState(initial);
  const refresh = usePreferencesRefresh();

  const update = async (change: Partial<CalendarPreferences>) => {
    const previous = preferences;
    setPreferences({ ...preferences, ...change });
    const result = await saveCalendarPreferences(change);
    if ("error" in result) {
      setPreferences(previous);
      toast.error(result.error);
    } else {
      setPreferences(result.preferences);
      toast.success("Preference saved.");
      await refresh(); // the Calendar and Today behind this pick up the new option
    }
  };

  return [preferences, update] as const;
}

const minutesLabel = (minutes: number) =>
  minutes === 60 ? "1 hour" : minutes === 120 ? "2 hours" : `${minutes} minutes`;

export function CalendarAreas({ preferences: initial }: { preferences: CalendarPreferences }) {
  const [preferences, update] = useCalendarPreferenceSaver(initial);

  return (
    <PreferenceAreas>
      <PreferenceArea
        title="First day of the week"
        description="Which day each week starts on in the month calendar."
      >
        <div className="max-w-sm">
          <OptionSelect
            value={String(preferences.weekStartsOn)}
            onValueChange={(v) => void update({ weekStartsOn: Number(v) as CalendarPreferences["weekStartsOn"] })}
            options={WEEK_START_OPTIONS.map((o) => ({ value: String(o.value), label: o.label }))}
            aria-label="First day of the week"
          />
        </div>
      </PreferenceArea>
      <PreferenceArea
        title="Default event length"
        description="How long a new event lasts until you change its end time."
      >
        <div className="max-w-sm">
          <OptionSelect
            value={String(preferences.defaultEventMinutes)}
            onValueChange={(v) =>
              void update({ defaultEventMinutes: Number(v) as CalendarPreferences["defaultEventMinutes"] })
            }
            options={EVENT_LENGTH_OPTIONS.map((m) => ({ value: String(m), label: minutesLabel(m) }))}
            aria-label="Default event length"
          />
        </div>
      </PreferenceArea>
    </PreferenceAreas>
  );
}

export function TodayAreas({ preferences: initial }: { preferences: CalendarPreferences }) {
  const [preferences, update] = useCalendarPreferenceSaver(initial);

  return (
    <PreferenceAreas>
      <PreferenceArea
        title="Snap interval"
        description="How finely the time grid rounds a click. Clicking it starts a new event at the nearest mark, and the grid draws a line at each one."
      >
        <div className="max-w-sm">
          <OptionSelect
            value={String(preferences.snapMinutes)}
            onValueChange={(v) => void update({ snapMinutes: Number(v) as CalendarPreferences["snapMinutes"] })}
            options={SNAP_OPTIONS.map((m) => ({ value: String(m), label: minutesLabel(m) }))}
            aria-label="Snap interval"
          />
        </div>
      </PreferenceArea>
    </PreferenceAreas>
  );
}

/* ── Reminders ────────────────────────────────────────────────────────────── */

export function ReminderAreas() {
  const push = useWebPush();
  const permission = useSyncExternalStore(subscribePermission, getPermission, getServerPermission);

  const askPermission = async () => {
    await Notification.requestPermission();
    notifyPermissionChanged();
  };

  return (
    <PreferenceAreas>
      <PreferenceArea
        title="Push notifications"
        description="Alerts that reach this device even when the app isn't open. This applies to this browser or device only."
      >
        {push.available ? (
          <div className="flex max-w-md items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {push.subscribed
                ? "On for this device. Alerts arrive even when the app is closed."
                : "Get alerts even when this tab is closed."}
            </p>
            <Button
              type="button"
              size="sm"
              variant={push.subscribed ? "outline" : "default"}
              className="shrink-0"
              disabled={push.busy}
              onClick={() => void (push.subscribed ? push.disable() : push.enable())}
            >
              {push.busy && <Loader2Icon className="animate-spin" />}
              {push.subscribed ? "Turn off" : "Enable"}
            </Button>
          </div>
        ) : push.needsInstall ? (
          <div className="flex max-w-md items-start gap-3 rounded-lg border bg-muted/40 p-3">
            <ShareIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="text-xs text-muted-foreground">
              To get push alerts on iPhone or iPad, tap <strong>Share</strong>, choose{" "}
              <strong>Add to Home Screen</strong>, then open the app from your Home Screen.
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Push notifications aren&apos;t available here: they need to be set up on the server and
            supported by this browser.
          </p>
        )}
        {push.error && (
          <p role="alert" className="text-sm text-destructive">
            {push.error}
          </p>
        )}
      </PreferenceArea>

      <PreferenceArea
        title="Desktop alerts"
        description="A pop-up on this screen when a reminder goes off while the app is open."
      >
        <div className="flex max-w-md items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {permission === "granted" && "On. A pop-up appears when a reminder goes off."}
            {permission === "default" && "Off. Allow them to get a pop-up when a reminder goes off."}
            {permission === "denied" &&
              "Blocked for this site. Allow notifications in your browser's site settings."}
            {permission === "unsupported" && "This browser doesn't support them."}
          </p>
          {permission === "default" && (
            <Button type="button" size="sm" className="shrink-0" onClick={() => void askPermission()}>
              <BellRingIcon />
              Allow
            </Button>
          )}
        </div>
      </PreferenceArea>
    </PreferenceAreas>
  );
}
