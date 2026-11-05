import * as z from "zod";

// ── Levels ──────────────────────────────────────────────────────────────────
// Priority ("how much does this matter") and urgency ("how soon does it need
// doing") are stored as level numbers, 0 = lowest. What each level is *called* is
// per-user (UserSettings.taskLabels), so renaming never touches task rows.
export const LEVEL_COUNT = 3;
export const DEFAULT_LEVEL = 1;

export type TaskLabels = { priority: string[]; urgency: string[] };

export const DEFAULT_TASK_LABELS: TaskLabels = {
  priority: ["Low", "Medium", "High"],
  urgency: ["Not urgent", "Soon", "Urgent"],
};

const labelName = z.string().trim().min(1, "Names can't be empty").max(24, "Keep names to 24 characters");

// One scale: exactly LEVEL_COUNT names, no two the same (they'd be indistinguishable).
const scale = z
  .array(labelName)
  .length(LEVEL_COUNT)
  .refine(
    (names) => new Set(names.map((n) => n.toLowerCase())).size === names.length,
    "Each level needs a different name",
  );

export const taskLabelsSchema = z.object({ priority: scale, urgency: scale });

/** Stored labels, or the defaults when nothing valid is stored. */
export function normalizeTaskLabels(raw: unknown): TaskLabels {
  const parsed = taskLabelsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_TASK_LABELS;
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

/** What the task form submits (create and edit). */
export const taskFieldsSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  notes: z.string().trim().max(2000).optional(),
  dueAt: isoInstant.nullable().optional(),
  priority: level.default(DEFAULT_LEVEL),
  urgency: level.default(DEFAULT_LEVEL),
  // Types and tags are created on first use, by name.
  type: z.string().trim().min(1).max(40).nullable().optional(),
  tags: z
    .array(z.string().trim().min(1).max(30))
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
