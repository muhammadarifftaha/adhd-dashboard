"use server";

import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { Prisma } from "@/generated/prisma/client";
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
  taskLabelsSchema,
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

/** Rename the priority/urgency levels. */
export async function saveTaskLabels(input: unknown): Promise<Result> {
  const userId = await currentUserId();
  if (!userId) return { error: "You must be signed in to rename levels." };

  const parsed = taskLabelsSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid names." };

  try {
    await prisma.userSettings.upsert({
      where: { id: userId },
      update: { taskLabels: parsed.data },
      create: { id: userId, taskLabels: parsed.data },
    });
  } catch (error) {
    logger.error({ error, userId, module: "tasks" }, "saveTaskLabels failed");
    return { error: "Could not save the names. Please try again." };
  }
  return undefined;
}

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
