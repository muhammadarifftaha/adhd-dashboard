"use client";

import { useState, type SubmitEvent } from "react";
import { format, parseISO } from "date-fns";
import { Link2Icon, Loader2Icon, PlusIcon, XIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Textarea } from "@components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@components/ui/dialog";
import { OptionSelect } from "@components/tasks/option-select";
import {
  addTaskLink,
  createTask,
  removeTaskLink,
  updateTask,
} from "@components/tasks/actions";
import {
  MAX_TAGS_PER_TASK,
  REMINDER_PRESETS,
  reminderChoiceFor,
  reminderFromPreset,
  type ReminderChoice,
  type TaskData,
  type TaskDTO,
} from "@lib/schema/task";

export type TaskDialogState =
  | { mode: "closed" }
  | { mode: "create"; parentId?: string }
  | { mode: "edit"; task: TaskDTO };

// A deadline with no time of day is stored as the end of that day; the form shows
// such a value as a date alone.
const END_OF_DAY = "23:59";

function splitInstant(iso: string | null) {
  if (!iso) return { date: "", time: "" };
  const d = parseISO(iso);
  const time = format(d, "HH:mm");
  return { date: format(d, "yyyy-MM-dd"), time: time === END_OF_DAY ? "" : time };
}

/** Level names as select options; the value is the stored level number. */
const levelOptions = (names: string[]) =>
  names.map((label, level) => ({ value: String(level), label }));

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

type Props = {
  state: TaskDialogState;
  data: TaskData;
  onClose: () => void;
  /** Called after anything changed, so the list reloads. */
  onChanged: () => Promise<void>;
};

export function TaskDialog({ state, data, onClose, onChanged }: Props) {
  const open = state.mode !== "closed";
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {state.mode !== "closed" && (
          <TaskForm
            // Remount per task so the form always starts from that task's values.
            key={state.mode === "edit" ? state.task.id : `new-${state.parentId ?? ""}`}
            state={state}
            data={data}
            onClose={onClose}
            onChanged={onChanged}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TaskForm({
  state,
  data,
  onClose,
  onChanged,
}: Props & { state: Exclude<TaskDialogState, { mode: "closed" }> }) {
  const editing = state.mode === "edit" ? state.task : null;
  const parent =
    state.mode === "create" && state.parentId
      ? data.tasks.find((t) => t.id === state.parentId)
      : undefined;

  const due = splitInstant(editing?.dueAt ?? null);
  const remind = splitInstant(editing?.reminderAt ?? null);

  const [title, setTitle] = useState(editing?.title ?? "");
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [priority, setPriority] = useState(editing?.priority ?? 1);
  const [urgency, setUrgency] = useState(editing?.urgency ?? 1);
  const [type, setType] = useState(editing?.type?.name ?? "");
  const [tags, setTags] = useState<string[]>(editing?.tags.map((t) => t.name) ?? []);
  const [tagDraft, setTagDraft] = useState("");
  const [dueDate, setDueDate] = useState(due.date);
  const [dueTime, setDueTime] = useState(due.time);
  // How the reminder is chosen: none, a preset relative to the deadline, or a custom
  // date and time (the two inputs below, which only appear for "custom").
  const [remindChoice, setRemindChoice] = useState<ReminderChoice>(
    reminderChoiceFor(editing?.dueAt ?? null, editing?.reminderAt ?? null),
  );
  const [remindDate, setRemindDate] = useState(remind.date);
  const [remindTime, setRemindTime] = useState(remind.time);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const addTag = (raw: string) => {
    const name = raw.trim();
    if (!name) return;
    setTags((current) =>
      current.some((t) => t.toLowerCase() === name.toLowerCase()) || current.length >= MAX_TAGS_PER_TASK
        ? current
        : [...current, name],
    );
    setTagDraft("");
  };

  const changeDueDate = (date: string) => {
    setDueDate(date);
    if (!date) {
      setDueTime("");
      // "10 minutes before" means nothing without a deadline.
      setRemindChoice((choice) => (choice === "none" || choice === "custom" ? choice : "none"));
    }
  };

  // The deadline as an instant, or null while it's empty or incomplete.
  const dueInstant = (): string | null => {
    if (!dueDate) return null;
    const d = new Date(`${dueDate}T${dueTime || END_OF_DAY}:00`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };

  const presetReminder = (choice: ReminderChoice): Date | null => {
    const preset = REMINDER_PRESETS.find((p) => p.value === choice);
    const due = dueInstant();
    return preset && due ? new Date(reminderFromPreset(due, preset.minutes)) : null;
  };

  const reminderOptions = [
    { value: "none", label: "No reminder" },
    // Presets are relative to the deadline, so they only exist once there is one.
    ...(dueDate ? REMINDER_PRESETS.map(({ value, label }) => ({ value, label })) : []),
    { value: "custom", label: "Custom date & time…" },
  ];

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    if (!title.trim()) return setError("Add a title.");

    // Resolve wall-clock fields to absolute instants here, where the browser's zone is known.
    let dueAt: string | null = null;
    if (dueDate) {
      const d = new Date(`${dueDate}T${dueTime || END_OF_DAY}:00`);
      if (Number.isNaN(d.getTime())) return setError("Pick a valid deadline.");
      dueAt = d.toISOString();
    }
    let reminderAt: string | null = null;
    if (remindChoice === "custom") {
      if (!remindDate) return setError("Pick a reminder date, or choose another reminder option.");
      const r = new Date(`${remindDate}T${remindTime || "09:00"}:00`);
      if (Number.isNaN(r.getTime())) return setError("Pick a valid reminder time.");
      if (r.getTime() <= Date.now()) return setError("Pick a reminder time in the future.");
      reminderAt = r.toISOString();
    } else if (remindChoice !== "none") {
      const r = presetReminder(remindChoice);
      if (!r) return setError("Set a deadline first, or choose a custom reminder time.");
      if (r.getTime() <= Date.now()) {
        return setError("That reminder time has already passed. Pick a later deadline or a custom time.");
      }
      reminderAt = r.toISOString();
    }

    // Anything typed in the tag box but not yet confirmed still counts.
    const finalTags = tagDraft.trim() ? [...tags, tagDraft.trim()] : tags;

    const fields = {
      title,
      notes,
      dueAt,
      priority,
      urgency,
      type: type.trim() || null,
      tags: finalTags,
      reminderAt,
    };

    setSaving(true);
    try {
      const result = editing
        ? await updateTask(editing.id, fields)
        : await createTask({ ...fields, parentId: parent?.id ?? null });
      if (result && "error" in result) return setError(result.error);
      toast.success(editing ? "Task updated." : "Task added.");
      await onChanged();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? "Edit task" : parent ? "New subtask" : "New task"}</DialogTitle>
        <DialogDescription>
          {parent ? `Part of “${parent.title}”.` : "Everything except the title is optional."}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <Field label="Title">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            autoFocus
            aria-label="Task title"
          />
        </Field>

        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Priority">
            <OptionSelect
              value={String(priority)}
              onValueChange={(v) => setPriority(Number(v))}
              options={levelOptions(data.labels.priority)}
              aria-label="Priority"
            />
          </Field>
          <Field label="Urgency">
            <OptionSelect
              value={String(urgency)}
              onValueChange={(v) => setUrgency(Number(v))}
              options={levelOptions(data.labels.urgency)}
              aria-label="Urgency"
            />
          </Field>
        </div>

        <Field label="Type">
          <Input
            value={type}
            onChange={(e) => setType(e.target.value)}
            list="task-type-options"
            placeholder="e.g. Work, Home — pick one or make a new one"
            maxLength={40}
            aria-label="Type"
          />
          <datalist id="task-type-options">
            {data.types.map((t) => (
              <option key={t.id} value={t.name} />
            ))}
          </datalist>
        </Field>

        <div className="flex flex-col gap-1 text-sm font-medium">
          <label htmlFor="task-tag-input">Tags</label>
          <div className="flex flex-wrap items-center gap-1">
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-normal"
              >
                {tag}
                <button
                  type="button"
                  onClick={() => setTags((c) => c.filter((t) => t !== tag))}
                  aria-label={`Remove tag ${tag}`}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              </span>
            ))}
          </div>
          <Input
            id="task-tag-input"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTag(tagDraft);
              }
            }}
            onBlur={() => addTag(tagDraft)}
            list="task-tag-options"
            placeholder="Type a tag, press Enter"
            maxLength={30}
            disabled={tags.length >= MAX_TAGS_PER_TASK}
          />
          <datalist id="task-tag-options">
            {data.tags.map((t) => (
              <option key={t.id} value={t.name} />
            ))}
          </datalist>
        </div>

        <fieldset className="flex flex-col gap-1 text-sm font-medium">
          <legend className="mb-1">Deadline</legend>
          <div className="flex gap-2">
            <Input
              type="date"
              value={dueDate}
              onChange={(e) => changeDueDate(e.target.value)}
              aria-label="Deadline date"
              className="min-w-0 flex-1"
            />
            <Input
              type="time"
              value={dueTime}
              onChange={(e) => setDueTime(e.target.value)}
              aria-label="Deadline time"
              disabled={!dueDate}
              className="w-28 shrink-0"
            />
            {dueDate && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Clear deadline"
                onClick={() => changeDueDate("")}
              >
                <XIcon />
              </Button>
            )}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-1.5 text-sm font-medium">
          <legend className="mb-1">Reminder</legend>
          <OptionSelect
            value={remindChoice}
            onValueChange={(v) => setRemindChoice(v as ReminderChoice)}
            options={reminderOptions}
            aria-label="Reminder"
          />
          {remindChoice === "custom" && (
            <div className="flex gap-2">
              <Input
                type="date"
                value={remindDate}
                onChange={(e) => setRemindDate(e.target.value)}
                aria-label="Reminder date"
                className="min-w-0 flex-1"
              />
              <Input
                type="time"
                value={remindTime}
                onChange={(e) => setRemindTime(e.target.value)}
                aria-label="Reminder time"
                disabled={!remindDate}
                className="w-28 shrink-0"
              />
            </div>
          )}
          {presetReminder(remindChoice) && (
            <p className="text-xs font-normal text-muted-foreground">
              Reminds you {format(presetReminder(remindChoice)!, "EEE d MMM, h:mm a")}
            </p>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {editing && <LinksSection task={editing} data={data} onChanged={onChanged} />}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2Icon className="animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </form>

    </>
  );
}

const RELATIONS = [
  { value: "blocks", label: "blocks" },
  { value: "blockedBy", label: "is blocked by" },
  { value: "related", label: "is related to" },
] as const;

/** Link this task to others. Saved immediately, independent of the form above. */
function LinksSection({
  task,
  data,
  onChanged,
}: {
  task: TaskDTO;
  data: TaskData;
  onChanged: () => Promise<void>;
}) {
  const [relation, setRelation] = useState<(typeof RELATIONS)[number]["value"]>("related");
  const [otherId, setOtherId] = useState("");
  const [busy, setBusy] = useState(false);

  // Read the current links from the freshly loaded data, so removals show up here.
  const current = data.tasks.find((t) => t.id === task.id) ?? task;
  const linkedIds = new Set(current.links.map((l) => l.otherId));
  const candidates = data.tasks.filter((t) => t.id !== task.id && !linkedIds.has(t.id));

  const run = async (work: () => Promise<{ error: string } | undefined>) => {
    setBusy(true);
    try {
      const result = await work();
      if (result?.error) toast.error(result.error);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    run(async () => {
      if (!otherId) return undefined;
      // "blockedBy" is the same link as "blocks" with the tasks swapped.
      const result =
        relation === "blockedBy"
          ? await addTaskLink(otherId, task.id, "BLOCKS")
          : await addTaskLink(task.id, otherId, relation === "blocks" ? "BLOCKS" : "RELATED");
      if (!result) setOtherId("");
      return result;
    });

  const phrase = { blocks: "Blocks", blockedBy: "Blocked by", related: "Related to" } as const;

  return (
    <section className="flex flex-col gap-2 border-t pt-3" aria-label="Linked tasks">
      <h3 className="flex items-center gap-1 text-sm font-medium">
        <Link2Icon className="size-4" /> Linked tasks
      </h3>

      {current.links.length > 0 && (
        <ul className="space-y-1">
          {current.links.map((link) => (
            <li key={link.id} className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{phrase[link.relation]}</span>
              <span className={link.otherDone ? "truncate line-through" : "truncate"}>{link.otherTitle}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                disabled={busy}
                onClick={() => void run(() => removeTaskLink(link.id))}
                aria-label={`Remove link to ${link.otherTitle}`}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {candidates.length > 0 && (
        <div className="flex gap-2">
          <OptionSelect
            value={relation}
            onValueChange={(v) => setRelation(v as typeof relation)}
            options={[...RELATIONS]}
            aria-label="Link type"
            className="w-40 shrink-0"
          />
          <OptionSelect
            value={otherId}
            onValueChange={setOtherId}
            options={candidates.map((t) => ({ value: t.id, label: t.title }))}
            placeholder="Choose a task…"
            aria-label="Task to link"
          />
          <Button type="button" size="sm" disabled={busy || !otherId} onClick={() => void add()}>
            <PlusIcon />
            Link
          </Button>
        </div>
      )}
    </section>
  );
}
