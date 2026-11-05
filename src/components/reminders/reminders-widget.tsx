"use client";

import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import { addHours, format, parseISO, startOfHour } from "date-fns";
import { BellOffIcon, CheckIcon, Loader2Icon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import {
  cancelReminder,
  createReminder,
  deleteReminder,
  listReminders,
  updateReminder,
} from "@components/reminders/actions";
import { cn } from "@lib/utils";
import type { ReminderDTO, ReminderStatus } from "@lib/schema/reminder";

// Delivery happens server-side on a timer, so poll to flip a reminder to "Delivered"
// on screen without a manual refresh.
const REFRESH_MS = 30_000;

const WHEN_FORMAT = "EEE d MMM, h:mm a";

// Pending/sending reminders are still upcoming; everything else is history.
const isUpcoming = (status: ReminderStatus) => status === "PENDING" || status === "SENDING";

const STATUS_LABEL: Partial<Record<ReminderStatus, string>> = {
  SENT: "Delivered",
  CANCELLED: "Cancelled",
  FAILED: "Failed",
};

// Default the form to the top of the next hour, in the browser's local zone.
function defaultWhen() {
  const next = startOfHour(addHours(new Date(), 1));
  return { date: format(next, "yyyy-MM-dd"), time: format(next, "HH:mm") };
}

/** Inline editor that replaces a pending reminder's row while it is being changed. */
function EditRow({
  reminder,
  onSaved,
  onCancel,
}: {
  reminder: ReminderDTO;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const initial = parseISO(reminder.remindAt);
  const [title, setTitle] = useState(reminder.title);
  const [date, setDate] = useState(format(initial, "yyyy-MM-dd"));
  const [time, setTime] = useState(format(initial, "HH:mm"));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmed = title.trim();
    if (!trimmed) return setError("Add a title.");
    const remindAt = new Date(`${date}T${time || "00:00"}:00`);
    if (Number.isNaN(remindAt.getTime())) return setError("Pick a date and time.");
    if (remindAt.getTime() <= Date.now()) return setError("Pick a time in the future.");

    setSaving(true);
    try {
      const result = await updateReminder(reminder.id, {
        title: trimmed,
        remindAt: remindAt.toISOString(),
      });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      toast.success("Reminder updated.");
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={save}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
      className="flex flex-col gap-2 rounded-md bg-muted/50 p-2"
      noValidate
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={200}
        aria-label="Edit reminder title"
        aria-invalid={error !== null}
        autoFocus
      />
      <div className="flex gap-2">
        <Input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          aria-label="Edit reminder date"
          className="min-w-0 flex-1"
        />
        <Input
          type="time"
          value={time}
          onChange={(e) => setTime(e.target.value)}
          aria-label="Edit reminder time"
          className="w-28 shrink-0"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
          Save
        </Button>
      </div>
    </form>
  );
}

export default function RemindersWidget() {
  const [reminders, setReminders] = useState<ReminderDTO[]>([]);
  const [loaded, setLoaded] = useState(false);

  const [title, setTitle] = useState("");
  const [{ date, time }, setWhen] = useState(defaultWhen);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Same stale-request-counter guard as the calendar widgets: a slow response
  // from a superseded load can't clobber a newer one.
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    const result = await listReminders();
    if (id !== requestId.current) return;
    setReminders(result);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(interval);
  }, [load]);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmed = title.trim();
    if (!trimmed) return setError("Add a title.");
    // Resolve the wall-clock fields to an absolute instant here, where the
    // browser's zone is known (the server only ever sees the instant).
    const remindAt = new Date(`${date}T${time || "00:00"}:00`);
    if (Number.isNaN(remindAt.getTime())) return setError("Pick a date and time.");
    if (remindAt.getTime() <= Date.now()) return setError("Pick a time in the future.");

    setSubmitting(true);
    try {
      const result = await createReminder({ title: trimmed, remindAt: remindAt.toISOString() });
      if ("error" in result) {
        setError(result.error);
        return;
      }
      toast.success(`Reminder set for ${format(remindAt, WHEN_FORMAT)}.`);
      setTitle("");
      setWhen(defaultWhen());
      await load();
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (reminder: ReminderDTO) => {
    setCancelling(reminder.id);
    try {
      const result = await cancelReminder(reminder.id);
      if (result?.error) toast.error(result.error);
      await load(); // also reflects "already delivered" if it fired in the meantime
    } finally {
      setCancelling(null);
    }
  };

  const handleDelete = async (reminder: ReminderDTO) => {
    setDeleting(reminder.id);
    try {
      const result = await deleteReminder(reminder.id);
      if (result?.error) toast.error(result.error);
      else toast.success("Reminder deleted.");
      if (editingId === reminder.id) setEditingId(null);
      await load();
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <form onSubmit={handleSubmit} className="flex shrink-0 flex-col gap-2" noValidate>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Remind me to…"
          maxLength={200}
          aria-label="Reminder"
          aria-invalid={error !== null}
        />
        <div className="flex gap-2">
          <Input
            type="date"
            value={date}
            onChange={(e) => setWhen((w) => ({ ...w, date: e.target.value }))}
            aria-label="Reminder date"
            className="min-w-0 flex-1"
          />
          <Input
            type="time"
            value={time}
            onChange={(e) => setWhen((w) => ({ ...w, time: e.target.value }))}
            aria-label="Reminder time"
            className="w-28 shrink-0"
          />
          <Button type="submit" size="sm" disabled={submitting} className="shrink-0">
            {submitting ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
            Add
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </form>

      {loaded && reminders.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center text-sm text-muted-foreground">
          <BellOffIcon className="size-5" />
          No reminders yet
        </div>
      ) : (
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {reminders.map((reminder) => {
            const upcoming = isUpcoming(reminder.status);
            if (editingId === reminder.id && reminder.status === "PENDING") {
              return (
                <li key={reminder.id}>
                  <EditRow
                    reminder={reminder}
                    onCancel={() => setEditingId(null)}
                    onSaved={async () => {
                      setEditingId(null);
                      await load();
                    }}
                  />
                </li>
              );
            }
            return (
              <li
                key={reminder.id}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50",
                  !upcoming && "text-muted-foreground",
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className={cn("truncate", reminder.status === "CANCELLED" && "line-through")}>
                    {reminder.title}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {format(parseISO(reminder.remindAt), WHEN_FORMAT)}
                    {STATUS_LABEL[reminder.status] && ` · ${STATUS_LABEL[reminder.status]}`}
                    {reminder.status === "SENDING" && " · Delivering…"}
                  </p>
                </div>
                {reminder.status === "PENDING" && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setEditingId(reminder.id)}
                      aria-label={`Edit reminder: ${reminder.title}`}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void handleCancel(reminder)}
                      disabled={cancelling === reminder.id}
                      aria-label={`Cancel reminder: ${reminder.title}`}
                    >
                      {cancelling === reminder.id ? (
                        <Loader2Icon className="animate-spin" />
                      ) : (
                        <XIcon />
                      )}
                    </Button>
                  </>
                )}
                {reminder.status !== "SENDING" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void handleDelete(reminder)}
                    disabled={deleting === reminder.id}
                    aria-label={`Delete reminder: ${reminder.title}`}
                  >
                    {deleting === reminder.id ? (
                      <Loader2Icon className="animate-spin" />
                    ) : (
                      <Trash2Icon />
                    )}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
