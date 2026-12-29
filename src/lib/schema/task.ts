import * as z from "zod";

// ── Levels ──────────────────────────────────────────────────────────────────
// Priority ("how much does this matter") and urgency ("how soon does it need
// doing") are stored as level numbers, 0 = lowest. What each level is *called* is
// per-user (UserSettings.taskLabels), so changing a label never touches task rows.
export const LEVEL_COUNT = 4;
export const DEFAULT_LEVEL = 1;

export type TaskLabels = { priority: string[]; urgency: string[] };

export const DEFAULT_TASK_LABELS: TaskLabels = {
  priority: ["Low", "Medium", "High", "Maximum"],
  urgency: ["Low", "Medium", "High", "Urgent"],
};

const labelName = z.string().trim().min(1, "Labels can't be empty").max(24, "Keep labels to 24 characters");

// One scale: exactly LEVEL_COUNT labels, no two the same (they'd be indistinguishable).
const scale = z
  .array(labelName)
  .length(LEVEL_COUNT)
  .refine(
    (names) => new Set(names.map((n) => n.toLowerCase())).size === names.length,
    "Each level needs a different label",
  );

/** The labels of one scale: what the label forms validate before saving. */
export const labelScaleSchema = scale;

export const taskLabelsSchema = z.object({ priority: scale, urgency: scale });
/** Change the labels of one scale or both; the one not mentioned keeps its labels. */
export const taskLabelsUpdateSchema = taskLabelsSchema
  .partial()
  .strict()
  .refine((update) => update.priority !== undefined || update.urgency !== undefined, "Nothing to change");

/**
 * Stored labels, with the defaults standing in for anything missing or invalid. Each
 * scale is checked on its own, so one bad scale doesn't throw away the other's labels.
 */
export function normalizeTaskLabels(raw: unknown): TaskLabels {
  const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const priority = scale.safeParse(stored.priority);
  const urgency = scale.safeParse(stored.urgency);
  return {
    priority: priority.success ? priority.data : DEFAULT_TASK_LABELS.priority,
    urgency: urgency.success ? urgency.data : DEFAULT_TASK_LABELS.urgency,
  };
}

// ── Limits (so one user can't grow rows without bound) ──────────────────────
export const MAX_TASKS = 1000;
export const MAX_SUBTASKS = 20;
export const MAX_TASK_TYPES = 30;
export const MAX_TASK_TAGS = 100;
export const MAX_TAGS_PER_TASK = 10;
export const MAX_LINKS_PER_TASK = 10;

export const LINK_KINDS = ["BLOCKS", "RELATED"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

// ── Input ───────────────────────────────────────────────────────────────────
const isoInstant = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "Invalid date/time");

const level = z.number().int().min(0).max(LEVEL_COUNT - 1);

// What a type or tag may be called. Shared by the forms that add and edit them, the
// task form, and the server, so they all agree.
export const TYPE_NAME_MAX = 40;
export const TAG_NAME_MAX = 30;
export const typeNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a type")
  .max(TYPE_NAME_MAX, `Keep types to ${TYPE_NAME_MAX} characters`);
export const tagNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a tag")
  .max(TAG_NAME_MAX, `Keep tags to ${TAG_NAME_MAX} characters`);

/** Drop repeats that differ only by case, keeping the first spelling. */
export function dedupeNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The position of the first name that repeats an earlier one, ignoring case; -1 if none does. */
export function firstRepeat(names: string[]): number {
  const seen = new Set<string>();
  return names.findIndex((name) => {
    const key = name.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}

export type NamedKindNoun = "type" | "tag";
export type NamedItem = { id: string; name: string };
/** A row of the types or tags editor. `savedId` is missing until the row has been saved. */
export type NameRow = { savedId?: string; name: string };

export const duplicateNameError = (noun: NamedKindNoun, name: string) =>
  `You already have a ${noun} called “${name}”.`;

/** What the types and tags editors validate before saving, with a problem shown on its own row. */
export const nameListSchema = (noun: NamedKindNoun) =>
  z.object({
    rows: z
      .array(z.object({ savedId: z.string().optional(), name: noun === "type" ? typeNameSchema : tagNameSchema }))
      .superRefine((rows, ctx) => {
        const repeat = firstRepeat(rows.map((row) => row.name));
        if (repeat === -1) return;
        ctx.addIssue({
          code: "custom",
          path: [repeat, "name"],
          message: duplicateNameError(noun, rows[repeat]!.name),
        });
      }),
  });

/**
 * What to send to the server to turn the `saved` list into the edited `rows`: only the
 * rows that are new or renamed, and the ids that were taken out. Unchanged rows are left
 * out so that saving doesn't undo a rename made in another tab.
 *
 * A row that was taken out and then typed in again is the same row, not a new one, so the
 * tasks that have it keep it.
 */
export function nameListChanges(saved: NamedItem[], rows: NameRow[]) {
  const kept = new Set(rows.map((row) => row.savedId));
  const savedNames = new Map(saved.map((item) => [item.id, item.name]));
  const gone = new Map(
    saved.filter((item) => !kept.has(item.id)).map((item) => [item.name.toLowerCase(), item.id]),
  );

  const items: Array<{ id?: string; name: string }> = [];
  for (const row of rows) {
    const name = row.name.trim();
    let id = row.savedId;
    if (!id) {
      id = gone.get(name.toLowerCase());
      gone.delete(name.toLowerCase());
    }
    if (!id) items.push({ name });
    else if (savedNames.get(id) !== name) items.push({ id, name });
  }
  return { items, removed: [...gone.values()] };
}

/** What the task form submits (create and edit). */
export const taskFieldsSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  notes: z.string().trim().max(2000).optional(),
  dueAt: isoInstant.nullable().optional(),
  priority: level.default(DEFAULT_LEVEL),
  urgency: level.default(DEFAULT_LEVEL),
  // A type or tag named here is created if it doesn't exist yet (they can also be
  // managed on their own, in Preferences).
  type: typeNameSchema.nullable().optional(),
  tags: z
    .array(tagNameSchema)
    .max(MAX_TAGS_PER_TASK)
    .default([])
    .transform(dedupeNames),
  reminderAt: isoInstant
    .refine((s) => Date.parse(s) > Date.now(), "Reminder time must be in the future")
    .nullable()
    .optional(),
});

export const createTaskSchema = taskFieldsSchema.extend({
  parentId: z.string().max(64).nullable().optional(),
});
export const updateTaskSchema = taskFieldsSchema;

export type TaskFields = z.infer<typeof taskFieldsSchema>;

// ── Reminder presets ────────────────────────────────────────────────────────
// A task's reminder is chosen relative to its deadline ("10 minutes before") or as a
// custom date and time. Presets are only a way to *pick* the time: what is stored is
// still the absolute reminder instant.
export const REMINDER_PRESETS = [
  { value: "0", label: "At the deadline", minutes: 0 },
  { value: "5", label: "5 minutes before", minutes: 5 },
  { value: "10", label: "10 minutes before", minutes: 10 },
  { value: "15", label: "15 minutes before", minutes: 15 },
  { value: "30", label: "30 minutes before", minutes: 30 },
  { value: "60", label: "1 hour before", minutes: 60 },
  { value: "120", label: "2 hours before", minutes: 120 },
  { value: "1440", label: "1 day before", minutes: 1440 },
] as const;

export type ReminderChoice = "none" | "custom" | (typeof REMINDER_PRESETS)[number]["value"];

/** The reminder instant (ISO) that is `minutes` before the deadline. */
export function reminderFromPreset(dueAt: string, minutes: number): string {
  return new Date(Date.parse(dueAt) - minutes * 60_000).toISOString();
}

/**
 * Which dropdown choice describes an existing reminder: a preset if it sits exactly
 * that long before the deadline, otherwise "custom" (and "none" when there isn't one).
 */
export function reminderChoiceFor(dueAt: string | null, reminderAt: string | null): ReminderChoice {
  if (!reminderAt) return "none";
  if (dueAt) {
    const preset = REMINDER_PRESETS.find(
      (p) => Date.parse(dueAt) - p.minutes * 60_000 === Date.parse(reminderAt),
    );
    if (preset) return preset.value;
  }
  return "custom";
}

// ── DTOs ────────────────────────────────────────────────────────────────────
export type TaskLinkDTO = {
  id: string;
  kind: LinkKind;
  /** "blocks": this task blocks the other; "blockedBy": the other blocks this one. */
  relation: "blocks" | "blockedBy" | "related";
  otherId: string;
  otherTitle: string;
  otherDone: boolean;
};

export type TaskDTO = {
  id: string;
  title: string;
  notes: string | null;
  completedAt: string | null;
  dueAt: string | null;
  priority: number;
  urgency: number;
  parentId: string | null;
  type: { id: string; name: string } | null;
  tags: { id: string; name: string }[];
  /** Pending reminder time; null if none, or if it has already fired. */
  reminderAt: string | null;
  links: TaskLinkDTO[];
  createdAt: string;
};

export type TaskData = {
  tasks: TaskDTO[];
  types: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  labels: TaskLabels;
};

// ── Ranking ─────────────────────────────────────────────────────────────────
export const SORT_MODES = ["smart", "due", "priority", "urgency", "newest"] as const;
export type SortMode = (typeof SORT_MODES)[number];

const dueMs = (t: TaskDTO) => (t.dueAt ? Date.parse(t.dueAt) : Infinity);

/** True when an unfinished task is still blocking this one. */
export function isBlocked(task: TaskDTO): boolean {
  return task.links.some((l) => l.relation === "blockedBy" && !l.otherDone);
}

/**
 * Order tasks for display. Done tasks always sink to the bottom. "smart" ranks by
 * urgency, then priority, then nearest deadline; the others sort on one field and
 * break ties the same way.
 */
export function sortTasks(tasks: TaskDTO[], mode: SortMode): TaskDTO[] {
  const smart = (a: TaskDTO, b: TaskDTO) =>
    b.urgency - a.urgency || b.priority - a.priority || dueMs(a) - dueMs(b);

  const primary: Record<SortMode, (a: TaskDTO, b: TaskDTO) => number> = {
    smart,
    due: (a, b) => dueMs(a) - dueMs(b) || smart(a, b),
    priority: (a, b) => b.priority - a.priority || smart(a, b),
    urgency: (a, b) => b.urgency - a.urgency || smart(a, b),
    newest: (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  };

  return [...tasks].sort((a, b) => {
    const aDone = a.completedAt !== null;
    const bDone = b.completedAt !== null;
    if (aDone !== bDone) return aDone ? 1 : -1;
    return primary[mode](a, b);
  });
}
