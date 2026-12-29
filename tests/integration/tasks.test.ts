import { describe, expect, it } from "vitest";

import { listReminders } from "@/components/reminders/actions";
import {
  addTaskLink,
  createTask,
  deleteTask,
  loadTasks,
  removeTaskLink,
  saveTaskLabels,
  saveTaskTags,
  saveTaskTypes,
  setTaskDone,
  updateTask,
} from "@/components/tasks/actions";
import { scanDueReminders } from "@/lib/reminders/scan";
import { DEFAULT_LAYOUTS, normalizeDashboardLayouts, parseDashboardLayouts, WIDGET_CONSTRAINTS } from "@/lib/schema/dashboard";
import { MAX_PENDING_REMINDERS } from "@/lib/schema/reminder";
import {
  DEFAULT_TASK_LABELS,
  LEVEL_COUNT,
  MAX_LINKS_PER_TASK,
  REMINDER_PRESETS,
  reminderChoiceFor,
  reminderFromPreset,
  MAX_SUBTASKS,
  MAX_TASKS,
  MAX_TASK_TAGS,
  MAX_TASK_TYPES,
  dedupeNames,
  isBlocked,
  normalizeTaskLabels,
  sortTasks,
  type TaskDTO,
} from "@/lib/schema/task";

import { prisma } from "../helpers/db";
import { signedInUser } from "../helpers/factories";
import { setCookieHeader } from "../helpers/next-mock-store";

const HOUR = 60 * 60 * 1000;
const inFuture = (ms = HOUR) => new Date(Date.now() + ms).toISOString();

const cookies = new Map<string, string>();

async function signInAs(username: string) {
  const jar = await signedInUser({ email: `${username}@example.com`, username });
  cookies.set(username, jar.cookie());
  setCookieHeader(jar.cookie());
  return prisma.user.findUniqueOrThrow({ where: { email: `${username}@example.com` } });
}
const switchTo = (username: string) => setCookieHeader(cookies.get(username) ?? "");

/** Create a task and return its id, failing the test if the action refused. */
async function make(input: Record<string, unknown>) {
  const result = await createTask(input);
  if ("error" in result) throw new Error(`createTask failed: ${result.error}`);
  return result.id;
}
const find = async (id: string) => (await loadTasks()).tasks.find((t) => t.id === id)!;

// ── pure helpers ────────────────────────────────────────────────────────────

function dto(over: Partial<TaskDTO>): TaskDTO {
  return {
    id: over.id ?? "t",
    title: "t",
    notes: null,
    completedAt: null,
    dueAt: null,
    priority: 1,
    urgency: 1,
    parentId: null,
    type: null,
    tags: [],
    reminderAt: null,
    links: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

describe("ranking", () => {
  const order = (tasks: TaskDTO[], mode: Parameters<typeof sortTasks>[1]) =>
    sortTasks(tasks, mode).map((t) => t.id);

  it("smart: urgency first, then priority, then the nearest deadline", () => {
    const tasks = [
      dto({ id: "low-urgent", urgency: 2, priority: 0 }),
      dto({ id: "high-calm", urgency: 0, priority: 2 }),
      dto({ id: "urgent-high", urgency: 2, priority: 2 }),
      dto({ id: "urgent-low-soon", urgency: 2, priority: 0, dueAt: "2026-01-02T00:00:00.000Z" }),
    ];
    expect(order(tasks, "smart")).toEqual(["urgent-high", "urgent-low-soon", "low-urgent", "high-calm"]);
  });

  it("sorts on a single field when asked, breaking ties the smart way", () => {
    const tasks = [
      dto({ id: "a", priority: 2, urgency: 0, dueAt: "2026-03-01T00:00:00.000Z" }),
      dto({ id: "b", priority: 2, urgency: 2, dueAt: "2026-02-01T00:00:00.000Z" }),
      dto({ id: "c", priority: 0, urgency: 2 }),
    ];
    expect(order(tasks, "priority")).toEqual(["b", "a", "c"]);
    expect(order(tasks, "urgency")).toEqual(["b", "c", "a"]);
    expect(order(tasks, "due")).toEqual(["b", "a", "c"]); // no deadline last
  });

  it("newest puts the latest-created first", () => {
    const tasks = [
      dto({ id: "old", createdAt: "2026-01-01T00:00:00.000Z" }),
      dto({ id: "new", createdAt: "2026-02-01T00:00:00.000Z" }),
    ];
    expect(order(tasks, "newest")).toEqual(["new", "old"]);
  });

  it("always sinks finished tasks to the bottom", () => {
    const tasks = [
      dto({ id: "done", urgency: 2, priority: 2, completedAt: "2026-01-05T00:00:00.000Z" }),
      dto({ id: "open", urgency: 0, priority: 0 }),
    ];
    for (const mode of ["smart", "due", "priority", "urgency", "newest"] as const) {
      expect(order(tasks, mode)).toEqual(["open", "done"]);
    }
  });

  it("is blocked only while something that blocks it is unfinished", () => {
    const link = (otherDone: boolean) => ({
      id: "l",
      kind: "BLOCKS" as const,
      relation: "blockedBy" as const,
      otherId: "x",
      otherTitle: "x",
      otherDone,
    });
    expect(isBlocked(dto({ links: [link(false)] }))).toBe(true);
    expect(isBlocked(dto({ links: [link(true)] }))).toBe(false);
    expect(isBlocked(dto({ links: [{ ...link(false), relation: "blocks" }] }))).toBe(false);
  });
});

describe("labels and tag names", () => {
  it("falls back to the usual labels when nothing valid is stored", () => {
    expect(normalizeTaskLabels(null)).toEqual(DEFAULT_TASK_LABELS);
    expect(normalizeTaskLabels({ priority: ["a"], urgency: [] })).toEqual(DEFAULT_TASK_LABELS);
  });

  it("has four levels each: Low, Medium, High and a new top level", () => {
    expect(DEFAULT_TASK_LABELS.priority).toEqual(["Low", "Medium", "High", "Maximum"]);
    expect(DEFAULT_TASK_LABELS.urgency).toEqual(["Low", "Medium", "High", "Urgent"]);
    expect(LEVEL_COUNT).toBe(4);
  });

  it("checks each scale on its own, so one bad scale keeps the other's labels", () => {
    const mine = ["a", "b", "c", "d"];
    expect(normalizeTaskLabels({ priority: mine, urgency: ["only", "three", "names"] })).toEqual({
      priority: mine,
      urgency: DEFAULT_TASK_LABELS.urgency,
    });
    expect(normalizeTaskLabels({ priority: ["x", "x", "y", "z"], urgency: mine })).toEqual({
      priority: DEFAULT_TASK_LABELS.priority, // duplicate labels: not valid
      urgency: mine,
    });
    for (const junk of [undefined, 5, "text", [], [1, 2]]) {
      expect(normalizeTaskLabels(junk)).toEqual(DEFAULT_TASK_LABELS);
    }
  });

  it("dedupes tag names ignoring case, keeping the first spelling", () => {
    expect(dedupeNames(["Home", "home", "Work", "HOME"])).toEqual(["Home", "Work"]);
  });
});

describe("reminder presets", () => {
  const due = "2026-06-10T12:00:00.000Z";
  const minus = (minutes: number) => new Date(Date.parse(due) - minutes * 60_000).toISOString();

  it("offers the expected presets, soonest first", () => {
    expect(REMINDER_PRESETS.map((p) => p.label)).toEqual([
      "At the deadline",
      "5 minutes before",
      "10 minutes before",
      "15 minutes before",
      "30 minutes before",
      "1 hour before",
      "2 hours before",
      "1 day before",
    ]);
    const minutes = REMINDER_PRESETS.map((p) => p.minutes);
    expect(minutes).toEqual([...minutes].sort((a, b) => a - b));
    expect(new Set(REMINDER_PRESETS.map((p) => p.value)).size).toBe(REMINDER_PRESETS.length);
  });

  it("computes the reminder instant before the deadline", () => {
    expect(reminderFromPreset(due, 0)).toBe(due);
    expect(reminderFromPreset(due, 10)).toBe("2026-06-10T11:50:00.000Z");
    expect(reminderFromPreset(due, 1440)).toBe("2026-06-09T12:00:00.000Z");
  });

  it("recognises which choice an existing reminder corresponds to", () => {
    expect(reminderChoiceFor(due, null)).toBe("none");
    expect(reminderChoiceFor(null, null)).toBe("none");
    for (const preset of REMINDER_PRESETS) {
      expect(reminderChoiceFor(due, minus(preset.minutes))).toBe(preset.value);
    }
  });

  it("treats anything else as custom, including any reminder when there is no deadline", () => {
    expect(reminderChoiceFor(due, minus(7))).toBe("custom"); // not a preset offset
    expect(reminderChoiceFor(due, "2030-01-01T09:00:00.000Z")).toBe("custom");
    expect(reminderChoiceFor(null, due)).toBe("custom");
  });

  it("round-trips: a preset reminder saved on a task is read back as that preset", async () => {
    await signInAs("ivy");
    const dueAt = inFuture(48 * HOUR);
    const id = await make({ title: "Preset", dueAt, reminderAt: reminderFromPreset(dueAt, 30) });

    const task = await find(id);
    expect(reminderChoiceFor(task.dueAt, task.reminderAt)).toBe("30");
  });
});

// ── actions ─────────────────────────────────────────────────────────────────

describe("createTask", () => {
  it("creates a task with sensible defaults", async () => {
    await signInAs("ivy");
    const id = await make({ title: "  Buy milk  " });

    expect(await find(id)).toMatchObject({
      title: "Buy milk",
      priority: 1,
      urgency: 1,
      completedAt: null,
      dueAt: null,
      type: null,
      tags: [],
      reminderAt: null,
      parentId: null,
    });
  });

  it("accepts every level of both scales, up to the new top ones", async () => {
    await signInAs("ivy");
    for (let level = 0; level < LEVEL_COUNT; level++) {
      const id = await make({ title: `level ${level}`, priority: level, urgency: level });
      expect(await find(id)).toMatchObject({ priority: level, urgency: level });
    }
  });

  it("stores the deadline, ranking, type, tags and notes", async () => {
    await signInAs("ivy");
    const due = inFuture(48 * HOUR);
    const id = await make({
      title: "File taxes",
      notes: "Receipts are in the blue folder",
      dueAt: due,
      priority: 2,
      urgency: 0,
      type: "Finance",
      tags: ["admin", "yearly"],
    });

    const task = await find(id);
    expect(task).toMatchObject({ notes: "Receipts are in the blue folder", dueAt: due, priority: 2, urgency: 0 });
    expect(task.type?.name).toBe("Finance");
    expect(task.tags.map((t) => t.name)).toEqual(["admin", "yearly"]);
  });

  it("reuses a type or tag that differs only by case instead of duplicating it", async () => {
    await signInAs("ivy");
    await make({ title: "a", type: "Work", tags: ["Urgent"] });
    await make({ title: "b", type: "work", tags: ["urgent", "URGENT"] });

    const data = await loadTasks();
    expect(data.types.map((t) => t.name)).toEqual(["Work"]);
    expect(data.tags.map((t) => t.name)).toEqual(["Urgent"]);
    expect(new Set(data.tasks.map((t) => t.type?.id)).size).toBe(1);
  });

  it("keeps one tag when the same new tag is created concurrently", async () => {
    const user = await signInAs("ivy");
    await Promise.all(Array.from({ length: 10 }, (_, i) => createTask({ title: `t${i}`, tags: ["Shared"] })));

    expect(await prisma.taskTag.count({ where: { userId: user.id } })).toBe(1);
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(10);
  });

  it.each([
    [{ title: " " }, "Title is required"],
    [{ title: "x", priority: 4 }, undefined], // one past the top level
    [{ title: "x", urgency: 4 }, undefined],
    [{ title: "x", urgency: -1 }, undefined],
    [{ title: "x", dueAt: "not a date" }, "Invalid date/time"],
    [{ title: "x", reminderAt: new Date(Date.now() - HOUR).toISOString() }, "Reminder time must be in the future"],
    [{ title: "x", tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, undefined],
  ])("rejects invalid input %#", async (input, message) => {
    await signInAs("ivy");
    const result = await createTask(input);
    expect("error" in result && (message ? result.error === message : true)).toBe(true);
  });

  it("needs a session", async () => {
    setCookieHeader("");
    expect(await createTask({ title: "x" })).toEqual({ error: "You must be signed in to add a task." });
  });

  it("caps the number of task types", async () => {
    const user = await signInAs("ivy");
    await prisma.taskType.createMany({
      data: Array.from({ length: MAX_TASK_TYPES }, (_, i) => ({ userId: user.id, name: `type-${i}` })),
    });
    expect(await createTask({ title: "x", type: "one too many" })).toEqual({
      error: `You can have at most ${MAX_TASK_TYPES} task types.`,
    });
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(0); // rolled back
  });
});

describe("a task's optional reminder", () => {
  it("creates a linked reminder that the scanner delivers as a notification", async () => {
    const user = await signInAs("ivy");
    const id = await make({ title: "Take out the bins", reminderAt: inFuture() });

    expect((await find(id)).reminderAt).not.toBeNull();
    const reminder = await prisma.reminder.findUniqueOrThrow({ where: { taskId: id } });
    expect(reminder).toMatchObject({ title: "Take out the bins", status: "PENDING", userId: user.id });

    // Make it due, then let the real scanner pick it up.
    await prisma.reminder.update({ where: { id: reminder.id }, data: { remindAt: new Date(Date.now() - 1000) } });
    expect(await scanDueReminders()).toMatchObject({ sent: 1 });

    const notes = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(notes.map((n) => n.title)).toEqual(["Take out the bins"]);
  });

  it("is hidden from the Reminders widget, which only lists standalone reminders", async () => {
    await signInAs("ivy");
    await make({ title: "Task reminder", reminderAt: inFuture() });
    expect(await listReminders()).toEqual([]);
  });

  it("moves, re-titles and clears with the task", async () => {
    await signInAs("ivy");
    const id = await make({ title: "Old", reminderAt: inFuture() });
    const later = inFuture(5 * HOUR);

    expect(await updateTask(id, { title: "New", reminderAt: later })).toBeUndefined();
    expect(await prisma.reminder.findUniqueOrThrow({ where: { taskId: id } })).toMatchObject({
      title: "New",
      remindAt: new Date(later),
    });

    expect(await updateTask(id, { title: "New", reminderAt: null })).toBeUndefined();
    expect(await prisma.reminder.count({ where: { taskId: id } })).toBe(0);
    expect((await find(id)).reminderAt).toBeNull();
  });

  it("re-arms a reminder that already fired when given a new time", async () => {
    await signInAs("ivy");
    const id = await make({ title: "Again", reminderAt: inFuture() });
    await prisma.reminder.update({ where: { taskId: id }, data: { status: "SENT", attempts: 1 } });
    expect((await find(id)).reminderAt).toBeNull(); // fired, so nothing pending

    await updateTask(id, { title: "Again", reminderAt: inFuture(2 * HOUR) });
    expect(await prisma.reminder.findUniqueOrThrow({ where: { taskId: id } })).toMatchObject({
      status: "PENDING",
      attempts: 0,
      deliveredAt: null,
    });
  });

  it("counts toward the pending-reminder cap", async () => {
    const user = await signInAs("ivy");
    await prisma.reminder.createMany({
      data: Array.from({ length: MAX_PENDING_REMINDERS }, (_, i) => ({
        userId: user.id,
        title: `r${i}`,
        remindAt: new Date(Date.now() + HOUR),
      })),
    });

    expect(await createTask({ title: "x", reminderAt: inFuture() })).toEqual({
      error: `You can have at most ${MAX_PENDING_REMINDERS} pending reminders.`,
    });
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("updateTask", () => {
  it("edits fields, swaps the type and replaces the tags", async () => {
    await signInAs("ivy");
    const id = await make({ title: "a", type: "Work", tags: ["x", "y"], priority: 0 });

    expect(await updateTask(id, { title: "b", type: "Home", tags: ["y", "z"], priority: 2 })).toBeUndefined();

    const task = await find(id);
    expect(task).toMatchObject({ title: "b", priority: 2 });
    expect(task.type?.name).toBe("Home");
    expect(task.tags.map((t) => t.name)).toEqual(["y", "z"]);

    await updateTask(id, { title: "b", type: null, tags: [] });
    expect(await find(id)).toMatchObject({ type: null, tags: [] });
  });

  it("cannot touch someone else's task", async () => {
    await signInAs("ivy");
    const id = await make({ title: "private" });
    await signInAs("max");

    expect(await updateTask(id, { title: "hijacked" })).toEqual({ error: "Task not found." });
    switchTo("ivy");
    expect((await find(id)).title).toBe("private");
  });

  it("drops a pending reminder rather than adding one to a finished task", async () => {
    await signInAs("ivy");
    const id = await make({ title: "done soon" });
    await setTaskDone(id, true);

    await updateTask(id, { title: "done soon", reminderAt: inFuture() });
    expect(await prisma.reminder.count({ where: { taskId: id } })).toBe(0);
  });
});

describe("completing tasks", () => {
  it("completes and reopens", async () => {
    await signInAs("ivy");
    const id = await make({ title: "x" });

    expect(await setTaskDone(id, true)).toBeUndefined();
    expect((await find(id)).completedAt).not.toBeNull();
    expect(await setTaskDone(id, false)).toBeUndefined();
    expect((await find(id)).completedAt).toBeNull();
  });

  it("completing a parent completes its open subtasks and cancels their reminders", async () => {
    await signInAs("ivy");
    const parent = await make({ title: "parent", reminderAt: inFuture() });
    const a = await make({ title: "a", parentId: parent, reminderAt: inFuture() });
    const b = await make({ title: "b", parentId: parent });
    await setTaskDone(b, true);
    const finishedAt = (await find(b)).completedAt;

    await setTaskDone(parent, true);

    const data = await loadTasks();
    expect(data.tasks.every((t) => t.completedAt !== null)).toBe(true);
    expect((await find(b)).completedAt).toBe(finishedAt); // already done: untouched
    expect(await prisma.reminder.count({ where: { taskId: { in: [parent, a] } } })).toBe(0);
  });

  it("reopening a subtask leaves the parent and siblings alone", async () => {
    await signInAs("ivy");
    const parent = await make({ title: "parent" });
    const a = await make({ title: "a", parentId: parent });
    const b = await make({ title: "b", parentId: parent });
    await setTaskDone(parent, true);

    await setTaskDone(a, false);

    expect((await find(a)).completedAt).toBeNull();
    expect((await find(b)).completedAt).not.toBeNull();
    expect((await find(parent)).completedAt).not.toBeNull();
  });

  it("cannot complete someone else's task", async () => {
    await signInAs("ivy");
    const id = await make({ title: "x" });
    await signInAs("max");
    expect(await setTaskDone(id, true)).toEqual({ error: "Task not found." });
  });
});

describe("subtasks (one level deep)", () => {
  it("nests a subtask under a task", async () => {
    await signInAs("ivy");
    const parent = await make({ title: "parent" });
    const child = await make({ title: "child", parentId: parent });
    expect((await find(child)).parentId).toBe(parent);
  });

  it("refuses a subtask of a subtask", async () => {
    await signInAs("ivy");
    const parent = await make({ title: "parent" });
    const child = await make({ title: "child", parentId: parent });

    expect(await createTask({ title: "grandchild", parentId: child })).toEqual({
      error: "Subtasks can't have their own subtasks.",
    });
  });

  it("refuses a parent that is missing or belongs to someone else", async () => {
    await signInAs("ivy");
    const theirs = await make({ title: "ivy's" });
    await signInAs("max");

    const expected = { error: "The parent task no longer exists." };
    expect(await createTask({ title: "x", parentId: theirs })).toEqual(expected);
    expect(await createTask({ title: "x", parentId: "nope" })).toEqual(expected);
  });

  it("caps subtasks per task", async () => {
    const user = await signInAs("ivy");
    const parent = await make({ title: "parent" });
    await prisma.task.createMany({
      data: Array.from({ length: MAX_SUBTASKS }, (_, i) => ({ userId: user.id, title: `s${i}`, parentId: parent })),
    });
    expect(await createTask({ title: "one more", parentId: parent })).toEqual({
      error: `A task can have at most ${MAX_SUBTASKS} subtasks.`,
    });
  });

  it("deleting a parent deletes its subtasks and their reminders", async () => {
    const user = await signInAs("ivy");
    const parent = await make({ title: "parent" });
    await make({ title: "child", parentId: parent, reminderAt: inFuture() });

    expect(await deleteTask(parent)).toBeUndefined();
    expect(await prisma.task.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.reminder.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe("deleteTask", () => {
  it("deletes the caller's task but not someone else's", async () => {
    await signInAs("ivy");
    const id = await make({ title: "x" });
    await signInAs("max");
    expect(await deleteTask(id)).toEqual({ error: "Task not found." });
    switchTo("ivy");
    expect(await deleteTask(id)).toBeUndefined();
    expect((await loadTasks()).tasks).toEqual([]);
  });
});

describe("task links", () => {
  it("links two tasks and shows the link from both sides", async () => {
    await signInAs("ivy");
    const a = await make({ title: "write draft" });
    const b = await make({ title: "publish" });

    expect(await addTaskLink(a, b, "BLOCKS")).toBeUndefined();

    const [ta, tb] = [await find(a), await find(b)];
    expect(ta.links).toMatchObject([{ relation: "blocks", otherId: b, otherTitle: "publish", otherDone: false }]);
    expect(tb.links).toMatchObject([{ relation: "blockedBy", otherId: a, otherTitle: "write draft" }]);
    expect(isBlocked(tb)).toBe(true);
    expect(isBlocked(ta)).toBe(false);

    await setTaskDone(a, true);
    expect(isBlocked(await find(b))).toBe(false); // the blocker is finished
  });

  it("supports plain related links, shown as related on both sides", async () => {
    await signInAs("ivy");
    const a = await make({ title: "a" });
    const b = await make({ title: "b" });
    await addTaskLink(a, b, "RELATED");
    expect((await find(a)).links[0]?.relation).toBe("related");
    expect((await find(b)).links[0]?.relation).toBe("related");
  });

  it("allows one link per pair, in either direction", async () => {
    await signInAs("ivy");
    const a = await make({ title: "a" });
    const b = await make({ title: "b" });
    await addTaskLink(a, b, "RELATED");

    const already = { error: "Those tasks are already linked." };
    expect(await addTaskLink(a, b, "BLOCKS")).toEqual(already);
    expect(await addTaskLink(b, a, "RELATED")).toEqual(already);
  });

  it("refuses links to itself, to unknown tasks, or of an unknown kind", async () => {
    await signInAs("ivy");
    const a = await make({ title: "a" });
    const b = await make({ title: "b" });

    expect(await addTaskLink(a, a, "RELATED")).toEqual({ error: "A task can't be linked to itself." });
    expect(await addTaskLink(a, "nope", "RELATED")).toEqual({ error: "Task not found." });
    expect(await addTaskLink(a, b, "FRIENDS")).toEqual({ error: "Invalid link type." });
  });

  it("cannot link to another user's task", async () => {
    await signInAs("ivy");
    const mine = await make({ title: "mine" });
    await signInAs("max");
    const theirs = await make({ title: "theirs" });

    expect(await addTaskLink(theirs, mine, "RELATED")).toEqual({ error: "Task not found." });
    expect(await prisma.taskLink.count()).toBe(0);
  });

  it("refuses blocking cycles, direct or through other tasks", async () => {
    await signInAs("ivy");
    const [a, b, c] = [await make({ title: "a" }), await make({ title: "b" }), await make({ title: "c" })];
    await addTaskLink(a, b, "BLOCKS"); // a before b
    await addTaskLink(b, c, "BLOCKS"); // b before c

    const cycle = { error: "That would make the tasks block each other." };
    expect(await addTaskLink(c, a, "BLOCKS")).toEqual(cycle); // c before a closes the loop
    // A related link isn't an ordering, so it's fine.
    expect(await addTaskLink(c, a, "RELATED")).toBeUndefined();
  });

  it("removes a link, only for its owner", async () => {
    await signInAs("ivy");
    const a = await make({ title: "a" });
    const b = await make({ title: "b" });
    await addTaskLink(a, b, "RELATED");
    const link = await prisma.taskLink.findFirstOrThrow();

    await signInAs("max");
    expect(await removeTaskLink(link.id)).toEqual({ error: "Link not found." });
    switchTo("ivy");
    expect(await removeTaskLink(link.id)).toBeUndefined();
    expect(await prisma.taskLink.count()).toBe(0);
  });

  it("deleting a task removes its links", async () => {
    await signInAs("ivy");
    const a = await make({ title: "a" });
    const b = await make({ title: "b" });
    await addTaskLink(a, b, "BLOCKS");
    await deleteTask(a);
    expect(await prisma.taskLink.count()).toBe(0);
    expect((await find(b)).links).toEqual([]);
  });
});

describe("labelling the priority and urgency levels", () => {
  it("defaults to the usual labels", async () => {
    await signInAs("ivy");
    expect((await loadTasks()).labels).toEqual(DEFAULT_TASK_LABELS);
  });

  it("saves custom labels for the caller only, leaving tasks untouched", async () => {
    await signInAs("ivy");
    const id = await make({ title: "x", priority: 3, urgency: 3 });
    const custom = {
      priority: ["Meh", "Okay", "Big deal", "Drop everything"],
      urgency: ["Whenever", "This week", "Tomorrow", "Now"],
    };

    expect(await saveTaskLabels(custom)).toBeUndefined();
    expect((await loadTasks()).labels).toEqual(custom);
    const task = await find(id);
    expect([task.priority, task.urgency]).toEqual([3, 3]); // the level is stored, not its label

    await signInAs("max");
    expect((await loadTasks()).labels).toEqual(DEFAULT_TASK_LABELS);
  });

  it("changes one scale's labels and leaves the other's alone", async () => {
    await signInAs("ivy");
    const newPriority = ["P1", "P2", "P3", "P4"];
    const newUrgency = ["U1", "U2", "U3", "U4"];

    expect(await saveTaskLabels({ priority: newPriority })).toBeUndefined();
    expect((await loadTasks()).labels).toEqual({ priority: newPriority, urgency: DEFAULT_TASK_LABELS.urgency });

    expect(await saveTaskLabels({ urgency: newUrgency })).toBeUndefined();
    expect((await loadTasks()).labels).toEqual({ priority: newPriority, urgency: newUrgency });
  });

  it("does not lose labels saved at the same moment as the other scale's", async () => {
    await signInAs("ivy");
    const priority = ["P1", "P2", "P3", "P4"];
    const urgency = ["U1", "U2", "U3", "U4"];

    await Promise.all([saveTaskLabels({ priority }), saveTaskLabels({ urgency })]);

    expect((await loadTasks()).labels).toEqual({ priority, urgency });
  });

  it("rejects empty, duplicate, overlong or wrongly-sized labels", async () => {
    await signInAs("ivy");
    const ok = ["A", "B", "C", "D"];
    expect(await saveTaskLabels({ priority: ["A", " ", "C", "D"] })).toBeTruthy();
    expect(await saveTaskLabels({ priority: ["A", "a", "C", "D"] })).toEqual({
      error: "Each level needs a different label",
    });
    expect(await saveTaskLabels({ urgency: ["x".repeat(25), "B", "C", "D"] })).toBeTruthy();
    expect(await saveTaskLabels({ priority: ["A", "B", "C"] })).toBeTruthy(); // one too few
    expect(await saveTaskLabels({ urgency: [...ok, "E"] })).toBeTruthy(); // one too many
    expect(await saveTaskLabels({})).toEqual({ error: "Nothing to change" });
    expect(await saveTaskLabels({ colour: ok })).toBeTruthy(); // not a scale
    expect(await saveTaskLabels({ priority: ok, urgency: ["A", "a", "C", "D"] })).toBeTruthy(); // one bad scale rejects all
    expect((await loadTasks()).labels).toEqual(DEFAULT_TASK_LABELS); // nothing was saved
  });

  it("needs a session", async () => {
    setCookieHeader("");
    expect(await saveTaskLabels(DEFAULT_TASK_LABELS)).toEqual({ error: "You must be signed in to change level labels." });
  });
});

describe("isolation", () => {
  it("only ever lists the caller's own tasks, types and tags", async () => {
    await signInAs("ivy");
    await make({ title: "ivy's", type: "Work", tags: ["a"] });
    await signInAs("max");
    await make({ title: "max's" });

    const data = await loadTasks();
    expect(data.tasks.map((t) => t.title)).toEqual(["max's"]);
    expect(data.types).toEqual([]);
    expect(data.tags).toEqual([]);

    setCookieHeader("");
    expect((await loadTasks()).tasks).toEqual([]);
  });
});

describe("limits and in-flight reminders", () => {
  it("caps the total number of tasks per user", async () => {
    const user = await signInAs("ivy");
    await prisma.task.createMany({
      data: Array.from({ length: MAX_TASKS }, (_, i) => ({ userId: user.id, title: `t${i}` })),
    });

    expect(await createTask({ title: "one too many" })).toEqual({
      error: `You can have at most ${MAX_TASKS} tasks.`,
    });
    // Another user is unaffected.
    await signInAs("max");
    expect("id" in (await createTask({ title: "fine" }))).toBe(true);
  });

  it("caps the links on one task", async () => {
    await signInAs("ivy");
    const hub = await make({ title: "hub" });
    for (let i = 0; i < MAX_LINKS_PER_TASK; i++) {
      expect(await addTaskLink(hub, await make({ title: `spoke${i}` }), "RELATED")).toBeUndefined();
    }
    const extra = await make({ title: "extra" });
    expect(await addTaskLink(hub, extra, "RELATED")).toEqual({
      error: `A task can have at most ${MAX_LINKS_PER_TASK} links.`,
    });
    expect((await find(extra)).links).toEqual([]);
  });

  it("leaves a reminder alone while it is being delivered, rather than fighting the scanner", async () => {
    await signInAs("ivy");
    const id = await make({ title: "Mid-flight", reminderAt: inFuture() });
    await prisma.reminder.update({ where: { taskId: id }, data: { status: "SENDING", attempts: 1 } });

    // Editing the task, or even clearing its reminder, must not touch the claimed row.
    expect(await updateTask(id, { title: "Renamed", reminderAt: null })).toBeUndefined();
    expect(await prisma.reminder.findUniqueOrThrow({ where: { taskId: id } })).toMatchObject({
      status: "SENDING",
      title: "Mid-flight",
      attempts: 1,
    });
    expect((await find(id)).title).toBe("Renamed");
  });

  it("deleting a task deletes its pending reminder so it can never fire", async () => {
    await signInAs("ivy");
    const id = await make({ title: "Ghost", reminderAt: inFuture() });
    const reminder = await prisma.reminder.findUniqueOrThrow({ where: { taskId: id } });
    await prisma.reminder.update({ where: { id: reminder.id }, data: { remindAt: new Date(Date.now() - 1000) } });

    await deleteTask(id);

    expect(await scanDueReminders()).toMatchObject({ claimed: 0, sent: 0 });
    expect(await prisma.notification.count()).toBe(0);
  });
});

describe("the dashboard layout for the Tasks card", () => {
  it("is large enough for the add row, filters and a couple of tasks", () => {
    expect(WIDGET_CONSTRAINTS.tasks).toEqual({ minW: 4, minH: 5 });
    const tasks = DEFAULT_LAYOUTS.lg!.find((item) => item.i === "tasks")!;
    expect(tasks.w).toBeGreaterThanOrEqual(4);
    expect(tasks.h).toBeGreaterThanOrEqual(5);
  });

  it("re-pins the minimum size on a layout saved before the card grew", () => {
    const old = { lg: [{ i: "tasks", x: 0, y: 0, w: 3, h: 3, minW: 3, minH: 2 }] };

    for (const layouts of [parseDashboardLayouts(old)!, normalizeDashboardLayouts(old)]) {
      expect(layouts.lg!.find((item) => item.i === "tasks")).toMatchObject({ minW: 4, minH: 5 });
    }
  });
});

// ── Types and tags as lists ───────────────────────────────────────────────────
type NamedList = Array<{ id: string; name: string }>;

// Types and tags are saved as a whole list, the same way, so one set of tests covers both.
describe.each([
  {
    noun: "type",
    Noun: "Type",
    save: saveTaskTypes,
    cap: MAX_TASK_TYPES,
    max: 40,
    empty: "Enter a type",
    tooLong: "Keep types to 40 characters",
    list: async (): Promise<NamedList> => (await loadTasks()).types,
    other: async (): Promise<NamedList> => (await loadTasks()).tags,
    attach: (name: string) => make({ title: "t", type: name }),
    attached: async (id: string) => (await find(id)).type ?? undefined,
    seed: (userId: string, names: string[]) =>
      prisma.taskType.createMany({ data: names.map((name) => ({ userId, name })) }),
    count: (userId: string) => prisma.taskType.count({ where: { userId } }),
  },
  {
    noun: "tag",
    Noun: "Tag",
    save: saveTaskTags,
    cap: MAX_TASK_TAGS,
    max: 30,
    empty: "Enter a tag",
    tooLong: "Keep tags to 30 characters",
    list: async (): Promise<NamedList> => (await loadTasks()).tags,
    other: async (): Promise<NamedList> => (await loadTasks()).types,
    attach: (name: string) => make({ title: "t", tags: [name] }),
    attached: async (id: string) => (await find(id)).tags[0],
    seed: (userId: string, names: string[]) =>
      prisma.taskTag.createMany({ data: names.map((name) => ({ userId, name })) }),
    count: (userId: string) => prisma.taskTag.count({ where: { userId } }),
  },
])("saving a whole list: $noun", (kind) => {
  const names = async () => (await kind.list()).map((row) => row.name).sort();
  const idOf = async (name: string) => (await kind.list()).find((row) => row.name === name)!.id;
  const duplicateError = (name: string) => ({ error: `You already have a ${kind.noun} called “${name}”.` });

  it(`adds ${kind.noun}s without any task to put them on, trimmed`, async () => {
    await signInAs("ivy");

    expect(await kind.save({ items: [{ name: "  Errands " }, { name: "Home" }] })).toHaveProperty("items");

    expect(await names()).toEqual(["Errands", "Home"]);
    expect((await loadTasks()).tasks).toEqual([]);
  });

  it("returns the list as saved, in order, with the ids of the new rows", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });

    const result = await kind.save({ items: [{ name: "Home" }] });

    expect(result).toEqual({ items: await kind.list() });
    expect(await kind.list()).toMatchObject([{ name: "Home" }, { name: "Work" }]);
  });

  it("saving an unchanged list, or an empty one, changes nothing", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });
    const before = await kind.list();

    expect(await kind.save({ items: before })).toHaveProperty("items");
    expect(await kind.save({ items: [] })).toHaveProperty("items"); // absent rows are left alone, not deleted
    expect(await kind.list()).toEqual(before);
  });

  it(`renames a ${kind.noun}, and every task that has it shows the new name`, async () => {
    await signInAs("ivy");
    const task = await kind.attach("Wrk");
    const [row] = await kind.list();

    expect(await kind.save({ items: [{ id: row!.id, name: " Work " }] })).toHaveProperty("items");

    expect(await kind.attached(task)).toEqual({ id: row!.id, name: "Work" }); // same row, new name
  });

  it("allows changing only the case of a name", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "work" }] });
    const id = await idOf("work");

    expect(await kind.save({ items: [{ id, name: "Work" }] })).toHaveProperty("items");
    expect(await names()).toEqual(["Work"]);
  });

  it("lets two names swap places, and a new row take a name that was just renamed away", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "a" }, { name: "b" }] });
    const [a, b] = [await idOf("a"), await idOf("b")];

    expect(await kind.save({ items: [{ id: a, name: "b" }, { id: b, name: "a" }] })).toHaveProperty("items");
    expect(await idOf("b")).toBe(a);
    expect(await idOf("a")).toBe(b);

    // Rename one away and reuse its old name for a new row, in one save.
    expect(await kind.save({ items: [{ id: a, name: "c" }, { name: "b" }] })).toHaveProperty("items");
    expect(await names()).toEqual(["a", "b", "c"]);
  });

  it("refuses a repeat, whatever the case, and then saves nothing at all", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }, { name: "Home" }] });
    const before = await kind.list();
    const home = await idOf("Home");

    // A new row that clashes with an existing one...
    expect(await kind.save({ items: [{ name: "work" }] })).toEqual(duplicateError("work"));
    // ...two new rows that clash with each other...
    expect(await kind.save({ items: [{ name: "Fresh" }, { name: "FRESH" }] })).toEqual(duplicateError("FRESH"));
    // ...and a rename onto another row, even alongside a new row that would be fine on its own.
    expect(await kind.save({ items: [{ id: home, name: "WORK" }, { name: "Valid" }] })).toEqual({
      error: expect.stringContaining(`You already have a ${kind.noun} called`),
    });

    expect(await kind.list()).toEqual(before); // nothing from any of them was kept
  });

  it("allows a row to be removed and its name used again in the same save", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });
    const old = await idOf("Work");

    expect(await kind.save({ items: [{ name: "Work" }], removed: [old] })).toHaveProperty("items");

    expect(await names()).toEqual(["Work"]);
    expect(await idOf("Work")).not.toBe(old); // a new row, not the old one
  });

  it(`removes a ${kind.noun}, and the tasks that had it keep existing`, async () => {
    await signInAs("ivy");
    const task = await kind.attach("Gone");
    const [row] = await kind.list();

    expect(await kind.save({ items: [], removed: [row!.id] })).toHaveProperty("items");

    expect(await names()).toEqual([]);
    expect(await kind.attached(task)).toBeUndefined(); // no longer on the task
    expect((await loadTasks()).tasks.map((t) => t.id)).toEqual([task]);
  });

  it("never deletes something this list didn't know about, such as one added in another tab", async () => {
    const user = await signInAs("ivy");
    await kind.save({ items: [{ name: "Mine" }] });
    const mine = await idOf("Mine");
    await kind.seed(user.id, ["Added elsewhere"]); // appears after this list was loaded

    expect(await kind.save({ items: [{ id: mine, name: "Mine, renamed" }] })).toHaveProperty("items");

    expect(await names()).toEqual(["Added elsewhere", "Mine, renamed"]);
  });

  it("rejects an empty name, saving nothing", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Keep" }] });

    expect(await kind.save({ items: [{ name: "New" }, { name: "   " }] })).toEqual({ error: kind.empty });
    expect(await names()).toEqual(["Keep"]);
  });

  it("rejects a name that is too long, saving nothing", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Keep" }] });

    expect(await kind.save({ items: [{ name: "New" }, { name: "x".repeat(kind.max + 1) }] })).toEqual({
      error: kind.tooLong,
    });
    expect(await names()).toEqual(["Keep"]);
  });

  it.each([[{}], [null], ["Work"], [{ items: "Work" }], [{ items: [{ name: 5 }] }]])(
    "rejects malformed input %j",
    async (input) => {
      await signInAs("ivy");
      expect(await kind.save(input)).toHaveProperty("error");
    },
  );

  it("rejects the same row twice, or one that is both edited and removed", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });
    const id = await idOf("Work");

    expect(await kind.save({ items: [{ id, name: "A" }, { id, name: "B" }] })).toEqual({ error: `Invalid ${kind.noun}s.` });
    expect(await kind.save({ items: [{ id, name: "A" }], removed: [id] })).toEqual({ error: `Invalid ${kind.noun}s.` });
    expect(await names()).toEqual(["Work"]);
  });

  it("refuses a row that doesn't exist, applying none of the rest", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });
    const id = await idOf("Work");

    expect(await kind.save({ items: [{ id, name: "Renamed" }, { id: "nope", name: "x" }] })).toEqual({
      error: `${kind.Noun} not found.`,
    });
    expect(await kind.save({ items: [{ name: "New" }], removed: ["nope"] })).toEqual({ error: `${kind.Noun} not found.` });
    expect(await names()).toEqual(["Work"]);
  });

  it("stops at the limit, counting the list as it will be after the save", async () => {
    const user = await signInAs("ivy");
    await kind.seed(user.id, Array.from({ length: kind.cap }, (_, i) => `n-${i}`));

    expect(await kind.save({ items: [{ name: "one too many" }] })).toEqual({
      error: `You can have at most ${kind.cap} ${kind.noun}s.`,
    });
    expect(await kind.count(user.id)).toBe(kind.cap);

    // At the limit a rename is fine, and so is swapping one row for another.
    const first = await idOf("n-0");
    expect(await kind.save({ items: [{ id: first, name: "renamed" }] })).toHaveProperty("items");
    expect(await kind.save({ items: [{ name: "swapped in" }], removed: [first] })).toHaveProperty("items");
    expect(await kind.count(user.id)).toBe(kind.cap);
  });

  it("makes only one when the same new name is saved many times at once", async () => {
    const user = await signInAs("ivy");
    const results = await Promise.all(Array.from({ length: 10 }, () => kind.save({ items: [{ name: "Work" }] })));

    expect(results.filter((r) => "items" in r)).toHaveLength(1);
    expect(results.filter((r) => "error" in r)).toHaveLength(9);
    expect(await kind.count(user.id)).toBe(1);
  });

  it(`keeps ${kind.noun}s apart from the other kind: the same word can be both`, async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Home" }] });
    const otherKind = kind.noun === "type" ? saveTaskTags : saveTaskTypes;

    expect(await otherKind({ items: [{ name: "Home" }] })).toHaveProperty("items");
    expect(await names()).toEqual(["Home"]);
    expect((await kind.other()).map((r) => r.name)).toEqual(["Home"]);
  });

  it("is the same row a task gets when it names one later, whatever the case", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });

    const task = await kind.attach("WORK");

    expect(await names()).toEqual(["Work"]); // not duplicated
    expect((await kind.attached(task))?.name).toBe("Work");
  });

  it("gives two people their own lists", async () => {
    await signInAs("ivy");
    await kind.save({ items: [{ name: "Work" }] });
    const ivys = await idOf("Work");
    await signInAs("max");

    expect(await kind.save({ items: [{ name: "Work" }] })).toHaveProperty("items"); // same name, no clash
    expect(await names()).toEqual(["Work"]);
    // ...and max cannot touch ivy's row.
    expect(await kind.save({ items: [{ id: ivys, name: "Hijacked" }] })).toEqual({ error: `${kind.Noun} not found.` });
    expect(await kind.save({ items: [], removed: [ivys] })).toEqual({ error: `${kind.Noun} not found.` });
    switchTo("ivy");
    expect(await names()).toEqual(["Work"]);
  });

  it("needs a session", async () => {
    setCookieHeader("");
    expect(await kind.save({ items: [{ name: "x" }] })).toEqual({
      error: `You must be signed in to edit your ${kind.noun}s.`,
    });
  });
});
