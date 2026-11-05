"use server";

import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { Prisma } from "@/generated/prisma/client";
import * as z from "zod";
import { MAX_PENDING_REMINDERS } from "@/lib/schema/reminder";
import {
  LINK_KINDS,
  MAX_LINKS_PER_TASK,
  MAX_SUBTASKS,
  MAX_TASKS,
  MAX_TASK_TAGS,
  MAX_TASK_TYPES,
  createTaskSchema,
  normalizeTaskLabels,
  tagNameSchema,
  taskLabelsUpdateSchema,
  typeNameSchema,
  updateTaskSchema,
  type LinkKind,
  type TaskData,
  type TaskDTO,
  type TaskLinkDTO,
} from "@/lib/schema/task";

type Tx = Prisma.TransactionClient;
type Result = { error: string } | undefined;

/** A failure whose message is safe to show the user (as opposed to a database error). */
class UserError extends Error {}

const UNAVAILABLE = "Task not found.";

async function currentUserId(): Promise<string | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user.id ?? null;
}

/** Run a write as one transaction, serialized per user so cap checks can't race. */
async function writeAsUser<T>(
  name: string,
  userId: string,
  work: (tx: Tx) => Promise<T>,
): Promise<{ value: T } | { error: string }> {
  try {
    const value = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      return work(tx);
    });
    return { value };
  } catch (error) {
    if (error instanceof UserError) return { error: error.message };
    logger.error({ error, userId, module: "tasks" }, `${name} failed`);
    return { error: "Something went wrong. Please try again." };
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

const taskInclude = {
  type: { select: { id: true, name: true } },
  tags: { select: { id: true, name: true }, orderBy: { name: "asc" } },
  reminder: { select: { remindAt: true, status: true } },
  linksFrom: { include: { to: { select: { id: true, title: true, completedAt: true } } } },
  linksTo: { include: { from: { select: { id: true, title: true, completedAt: true } } } },
} satisfies Prisma.TaskInclude;

type TaskRow = Prisma.TaskGetPayload<{ include: typeof taskInclude }>;

function toDTO(task: TaskRow): TaskDTO {
  const links: TaskLinkDTO[] = [
    ...task.linksFrom.map((l) => ({
      id: l.id,
      kind: l.kind as LinkKind,
      relation: l.kind === "BLOCKS" ? ("blocks" as const) : ("related" as const),
      otherId: l.to.id,
      otherTitle: l.to.title,
      otherDone: l.to.completedAt !== null,
    })),
    ...task.linksTo.map((l) => ({
      id: l.id,
      kind: l.kind as LinkKind,
      relation: l.kind === "BLOCKS" ? ("blockedBy" as const) : ("related" as const),
      otherId: l.from.id,
      otherTitle: l.from.title,
      otherDone: l.from.completedAt !== null,
    })),
  ];

  const pending = task.reminder && ["PENDING", "SENDING"].includes(task.reminder.status);
  return {
    id: task.id,
    title: task.title,
    notes: task.notes,
    completedAt: task.completedAt?.toISOString() ?? null,
    dueAt: task.dueAt?.toISOString() ?? null,
    priority: task.priority,
    urgency: task.urgency,
    parentId: task.parentId,
    type: task.type,
    tags: task.tags,
    reminderAt: pending ? task.reminder!.remindAt.toISOString() : null,
    links,
    createdAt: task.createdAt.toISOString(),
  };
}

/** Everything the widget needs in one round trip. */
export async function loadTasks(): Promise<TaskData> {
  const empty: TaskData = { tasks: [], types: [], tags: [], labels: normalizeTaskLabels(null) };
  const userId = await currentUserId();
  if (!userId) return empty;

  const [tasks, types, tags, settings] = await Promise.all([
    prisma.task.findMany({
      where: { userId },
      include: taskInclude,
      orderBy: { createdAt: "desc" },
      take: MAX_TASKS,
    }),
    prisma.taskType.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.taskTag.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.userSettings.findUnique({ where: { id: userId }, select: { taskLabels: true } }),
  ]);

  return {
    tasks: tasks.map(toDTO),
    types,
    tags,
    labels: normalizeTaskLabels(settings?.taskLabels),
  };
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** Find a type by name (ignoring case), creating it on first use. */
async function resolveType(tx: Tx, userId: string, name: string | null | undefined) {
  if (!name) return null;
  const existing = await tx.taskType.findFirst({
    where: { userId, name: { equals: name, mode: "insensitive" } },
  });
  if (existing) return existing.id;
  if ((await tx.taskType.count({ where: { userId } })) >= MAX_TASK_TYPES) {
    throw new UserError(`You can have at most ${MAX_TASK_TYPES} task types.`);
  }
  return (await tx.taskType.create({ data: { userId, name } })).id;
}

async function resolveTags(tx: Tx, userId: string, names: string[]) {
  const ids: string[] = [];
  for (const name of names) {
    const existing = await tx.taskTag.findFirst({
      where: { userId, name: { equals: name, mode: "insensitive" } },
    });
    if (existing) {
      ids.push(existing.id);
      continue;
    }
    if ((await tx.taskTag.count({ where: { userId } })) >= MAX_TASK_TAGS) {
      throw new UserError(`You can have at most ${MAX_TASK_TAGS} tags.`);
    }
    ids.push((await tx.taskTag.create({ data: { userId, name } })).id);
  }
  return ids;
}

/**
 * Make the task's optional reminder match `remindAt` (null = no reminder). It is a
 * normal Reminder row linked by taskId, so the existing scanner delivers it.
 */
async function syncReminder(
  tx: Tx,
  userId: string,
  taskId: string,
  title: string,
  remindAt: string | null | undefined,
) {
  const existing = await tx.reminder.findUnique({ where: { taskId } });
  // Being delivered right now: leave it alone rather than fight the scanner.
  if (existing?.status === "SENDING") return;

  if (!remindAt) {
    if (existing) await tx.reminder.delete({ where: { id: existing.id } });
    return;
  }

  if (existing?.status !== "PENDING") {
    const pending = await tx.reminder.count({ where: { userId, status: "PENDING" } });
    if (pending >= MAX_PENDING_REMINDERS) {
      throw new UserError(`You can have at most ${MAX_PENDING_REMINDERS} pending reminders.`);
    }
  }

  const data = {
    title,
    remindAt: new Date(remindAt),
    status: "PENDING",
    attempts: 0,
    deliveredAt: null,
  };
  if (existing) await tx.reminder.update({ where: { id: existing.id }, data });
  else await tx.reminder.create({ data: { ...data, userId, taskId } });
}

export async function createTask(input: unknown): Promise<{ id: string } | { error: string }> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to add a task." };

  const parsed = createTaskSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid task." };
  const data = parsed.data;

  const result = await writeAsUser("createTask", userId, async (tx) => {
    if ((await tx.task.count({ where: { userId } })) >= MAX_TASKS) {
      throw new UserError(`You can have at most ${MAX_TASKS} tasks.`);
    }

    if (data.parentId) {
      const parent = await tx.task.findFirst({ where: { id: data.parentId, userId } });
      if (!parent) throw new UserError("The parent task no longer exists.");
      // Subtasks go one level deep only.
      if (parent.parentId) throw new UserError("Subtasks can't have their own subtasks.");
      if ((await tx.task.count({ where: { parentId: parent.id } })) >= MAX_SUBTASKS) {
        throw new UserError(`A task can have at most ${MAX_SUBTASKS} subtasks.`);
      }
    }

    const typeId = await resolveType(tx, userId, data.type);
    const tagIds = await resolveTags(tx, userId, data.tags);

    const task = await tx.task.create({
      data: {
        userId,
        title: data.title,
        notes: data.notes || null,
        dueAt: data.dueAt ? new Date(data.dueAt) : null,
        priority: data.priority,
        urgency: data.urgency,
        parentId: data.parentId ?? null,
        typeId,
        tags: { connect: tagIds.map((id) => ({ id })) },
      },
    });
    await syncReminder(tx, userId, task.id, task.title, data.reminderAt);
    return task.id;
  });

  return "error" in result ? result : { id: result.value };
}

export async function updateTask(id: string, input: unknown): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to edit a task." };

  const parsed = updateTaskSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid task." };
  const data = parsed.data;

  const result = await writeAsUser("updateTask", userId, async (tx) => {
    const existing = await tx.task.findFirst({ where: { id, userId } });
    if (!existing) throw new UserError(UNAVAILABLE);

    const typeId = await resolveType(tx, userId, data.type);
    const tagIds = await resolveTags(tx, userId, data.tags);

    await tx.task.update({
      where: { id },
      data: {
        title: data.title,
        notes: data.notes || null,
        dueAt: data.dueAt ? new Date(data.dueAt) : null,
        priority: data.priority,
        urgency: data.urgency,
        typeId,
        tags: { set: tagIds.map((tagId) => ({ id: tagId })) },
      },
    });
    // A finished task has nothing left to be reminded of.
    await syncReminder(tx, userId, id, data.title, existing.completedAt ? null : data.reminderAt);
  });

  return "error" in result ? result : undefined;
}

/**
 * Tick a task off (or reopen it). Completing a parent also completes its open
 * subtasks; reopening one leaves the others as they are. Completed tasks drop
 * their pending reminder.
 */
export async function setTaskDone(id: string, done: boolean): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to update a task." };

  const result = await writeAsUser("setTaskDone", userId, async (tx) => {
    const task = await tx.task.findFirst({ where: { id, userId }, select: { id: true } });
    if (!task) throw new UserError(UNAVAILABLE);

    if (!done) {
      await tx.task.update({ where: { id }, data: { completedAt: null } });
      return;
    }

    const children = await tx.task.findMany({
      where: { parentId: id, completedAt: null },
      select: { id: true },
    });
    const ids = [id, ...children.map((c) => c.id)];
    await tx.task.updateMany({
      where: { id: { in: ids }, completedAt: null },
      data: { completedAt: new Date() },
    });
    await tx.reminder.deleteMany({ where: { taskId: { in: ids }, status: "PENDING" } });
  });

  return "error" in result ? result : undefined;
}

/** Delete a task, its subtasks, its reminder and its links. */
export async function deleteTask(id: string): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to delete a task." };

  try {
    const { count } = await prisma.task.deleteMany({ where: { id, userId } });
    if (count === 0) return { error: UNAVAILABLE };
  } catch (error) {
    logger.error({ error, userId, id, module: "tasks" }, "deleteTask failed");
    return { error: "Could not delete the task. Please try again." };
  }
  return undefined;
}

// ── Links ───────────────────────────────────────────────────────────────────

export async function addTaskLink(fromId: string, toId: string, kind: string): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to link tasks." };
  if (!(LINK_KINDS as readonly string[]).includes(kind)) return { error: "Invalid link type." };
  if (fromId === toId) return { error: "A task can't be linked to itself." };

  const result = await writeAsUser("addTaskLink", userId, async (tx) => {
    const owned = await tx.task.count({ where: { id: { in: [fromId, toId] }, userId } });
    if (owned !== 2) throw new UserError(UNAVAILABLE);

    // One link per pair, whichever way round it was made.
    const already = await tx.taskLink.findFirst({
      where: { OR: [{ fromId, toId }, { fromId: toId, toId: fromId }] },
    });
    if (already) throw new UserError("Those tasks are already linked.");

    for (const taskId of [fromId, toId]) {
      const count = await tx.taskLink.count({ where: { OR: [{ fromId: taskId }, { toId: taskId }] } });
      if (count >= MAX_LINKS_PER_TASK) {
        throw new UserError(`A task can have at most ${MAX_LINKS_PER_TASK} links.`);
      }
    }

    if (kind === "BLOCKS") {
      // `from` must finish before `to`. That's a deadlock if `to` already (even
      // indirectly) has to finish before `from`, so walk the blocking edges from `to`.
      const edges = await tx.taskLink.findMany({
        where: { kind: "BLOCKS", from: { userId } },
        select: { fromId: true, toId: true },
      });
      const next = new Map<string, string[]>();
      for (const e of edges) next.set(e.fromId, [...(next.get(e.fromId) ?? []), e.toId]);

      const seen = new Set<string>();
      const stack = [toId];
      while (stack.length) {
        const current = stack.pop()!;
        if (current === fromId) throw new UserError("That would make the tasks block each other.");
        if (seen.has(current)) continue;
        seen.add(current);
        stack.push(...(next.get(current) ?? []));
      }
    }

    await tx.taskLink.create({ data: { fromId, toId, kind } });
  });

  return "error" in result ? result : undefined;
}

export async function removeTaskLink(id: string): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to unlink tasks." };

  try {
    const { count } = await prisma.taskLink.deleteMany({ where: { id, from: { userId } } });
    if (count === 0) return { error: "Link not found." };
  } catch (error) {
    logger.error({ error, userId, id, module: "tasks" }, "removeTaskLink failed");
    return { error: "Could not remove the link. Please try again." };
  }
  return undefined;
}

// ── Labels, types, tags ─────────────────────────────────────────────────────

/**
 * Set the labels of the priority levels, the urgency levels, or both. A scale that
 * isn't in the input keeps its labels, so the two can be edited (and saved) independently.
 */
export async function saveTaskLabels(input: unknown): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to change level labels." };

  const parsed = taskLabelsUpdateSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid labels." };

  const result = await writeAsUser("saveTaskLabels", userId, async (tx) => {
    // Read-merge-write under the per-user lock, so two quick saves can't overwrite each other.
    const current = await tx.userSettings.findUnique({ where: { id: userId }, select: { taskLabels: true } });
    const merged = { ...normalizeTaskLabels(current?.taskLabels), ...parsed.data };
    await tx.userSettings.upsert({
      where: { id: userId },
      update: { taskLabels: merged },
      create: { id: userId, taskLabels: merged },
    });
  });
  return "error" in result ? result : undefined;
}

// ── Managing types and tags directly ────────────────────────────────────────
// Types and tags can be made while adding a task (see resolveType/resolveTags), but
// are also managed on their own: added, renamed and deleted from Preferences.

type NamedKind = {
  noun: "type" | "tag";
  cap: number;
  schema: z.ZodString;
  findOther(tx: Tx, userId: string, name: string, exceptId?: string): Promise<unknown>;
  count(tx: Tx, userId: string): Promise<number>;
  create(tx: Tx, userId: string, name: string): Promise<unknown>;
  rename(tx: Tx, userId: string, id: string, name: string): Promise<number>;
};

// Names are unique per person ignoring case ("Work" and "work" are the same type).
const sameName = (name: string, exceptId?: string) => ({
  name: { equals: name, mode: "insensitive" as const },
  ...(exceptId ? { NOT: { id: exceptId } } : {}),
});

const TYPE_KIND: NamedKind = {
  noun: "type",
  cap: MAX_TASK_TYPES,
  schema: typeNameSchema,
  findOther: (tx, userId, name, exceptId) => tx.taskType.findFirst({ where: { userId, ...sameName(name, exceptId) } }),
  count: (tx, userId) => tx.taskType.count({ where: { userId } }),
  create: (tx, userId, name) => tx.taskType.create({ data: { userId, name } }),
  rename: async (tx, userId, id, name) => (await tx.taskType.updateMany({ where: { id, userId }, data: { name } })).count,
};

const TAG_KIND: NamedKind = {
  noun: "tag",
  cap: MAX_TASK_TAGS,
  schema: tagNameSchema,
  findOther: (tx, userId, name, exceptId) => tx.taskTag.findFirst({ where: { userId, ...sameName(name, exceptId) } }),
  count: (tx, userId) => tx.taskTag.count({ where: { userId } }),
  create: (tx, userId, name) => tx.taskTag.create({ data: { userId, name } }),
  rename: async (tx, userId, id, name) => (await tx.taskTag.updateMany({ where: { id, userId }, data: { name } })).count,
};

const duplicate = (kind: NamedKind, name: string) => `You already have a ${kind.noun} called “${name}”.`;

async function createNamed(kind: NamedKind, input: unknown): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: `You must be signed in to add a ${kind.noun}.` };

  const parsed = z.object({ name: kind.schema }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? `Invalid ${kind.noun}.` };
  const { name } = parsed.data;

  const result = await writeAsUser(`create ${kind.noun}`, userId, async (tx) => {
    if (await kind.findOther(tx, userId, name)) throw new UserError(duplicate(kind, name));
    if ((await kind.count(tx, userId)) >= kind.cap) {
      throw new UserError(`You can have at most ${kind.cap} ${kind.noun}s.`);
    }
    await kind.create(tx, userId, name);
  });
  return "error" in result ? result : undefined;
}

async function renameNamed(kind: NamedKind, id: string, input: unknown): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: `You must be signed in to edit a ${kind.noun}.` };

  const parsed = z.object({ name: kind.schema }).safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? `Invalid ${kind.noun}.` };
  const { name } = parsed.data;

  const result = await writeAsUser(`rename ${kind.noun}`, userId, async (tx) => {
    // Another one with this name is a clash; this one under a different case ("work" -> "Work") is not.
    if (await kind.findOther(tx, userId, name, id)) throw new UserError(duplicate(kind, name));
    if ((await kind.rename(tx, userId, id, name)) === 0) {
      throw new UserError(`${kind.noun === "type" ? "Type" : "Tag"} not found.`);
    }
  });
  return "error" in result ? result : undefined;
}

/** Add a type of your own, without needing a task to put it on. */
export const createTaskType = async (input: unknown): Promise<Result> => createNamed(TYPE_KIND, input);
/** Change a type's name; every task that has it shows the new name. */
export const renameTaskType = async (id: string, input: unknown): Promise<Result> =>
  renameNamed(TYPE_KIND, id, input);
/** Add a tag of your own, without needing a task to put it on. */
export const createTaskTag = async (input: unknown): Promise<Result> => createNamed(TAG_KIND, input);
/** Change a tag's name; every task that has it shows the new name. */
export const renameTaskTag = async (id: string, input: unknown): Promise<Result> =>
  renameNamed(TAG_KIND, id, input);

/** Delete a type; tasks that used it keep existing, just uncategorised. */
export async function deleteTaskType(id: string): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in." };
  const { count } = await prisma.taskType.deleteMany({ where: { id, userId } });
  return count === 0 ? { error: "Type not found." } : undefined;
}

/** Delete a tag; it's removed from every task that had it. */
export async function deleteTaskTag(id: string): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in." };
  const { count } = await prisma.taskTag.deleteMany({ where: { id, userId } });
  return count === 0 ? { error: "Tag not found." } : undefined;
}
