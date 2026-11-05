"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SubmitEvent,
} from "react";
import { format, isPast, parseISO } from "date-fns";
import {
  BellIcon,
  CalendarIcon,
  FlagIcon,
  ListChecksIcon,
  LockIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  SettingsIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Checkbox } from "@components/ui/checkbox";
import { Input } from "@components/ui/input";
import { createTask, deleteTask, loadTasks, setTaskDone } from "@components/tasks/actions";
import { ManageDialog } from "@components/tasks/manage-dialog";
import { OptionSelect } from "@components/tasks/option-select";
import { TaskDialog, type TaskDialogState } from "@components/tasks/task-dialog";
import { cn } from "@lib/utils";
import {
  DEFAULT_TASK_LABELS,
  SORT_MODES,
  isBlocked,
  sortTasks,
  type SortMode,
  type TaskData,
  type TaskDTO,
} from "@lib/schema/task";

const EMPTY: TaskData = { tasks: [], types: [], tags: [], labels: DEFAULT_TASK_LABELS };

const SORT_LABEL: Record<SortMode, string> = {
  smart: "Smart rank",
  due: "Deadline",
  priority: "Priority",
  urgency: "Urgency",
  newest: "Newest",
};

type StatusFilter = "open" | "done" | "all";

// Stands in for "no filter" in the filter pickers, whose items need a non-empty value.
const ALL = "__all";

// One tone per level (lowest to highest); the same scale is used for priority and urgency.
const LEVEL_TONE = [
  "bg-muted text-muted-foreground",
  "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  "bg-orange-500/15 text-orange-700 dark:text-orange-400",
  "bg-red-500/20 font-medium text-red-700 dark:text-red-400",
];

const chip = "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-none";

export default function TasksWidget() {
  const [data, setData] = useState<TaskData>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  const [status, setStatus] = useState<StatusFilter>("open");
  const [sort, setSort] = useState<SortMode>("smart");
  const [typeFilter, setTypeFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");

  const [quickTitle, setQuickTitle] = useState("");
  const [quickError, setQuickError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [dialog, setDialog] = useState<TaskDialogState>({ mode: "closed" });
  const [managing, setManaging] = useState(false);

  // Guard against a slow, superseded response overwriting a newer one.
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    const result = await loadTasks();
    if (id !== requestId.current) return;
    setData(result);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const quickAdd = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setQuickError(null);
    if (!quickTitle.trim()) return setQuickError("Add a title.");

    setAdding(true);
    try {
      const result = await createTask({ title: quickTitle });
      if ("error" in result) return setQuickError(result.error);
      setQuickTitle("");
      await load();
    } finally {
      setAdding(false);
    }
  };

  const act = async (id: string, work: () => Promise<{ error: string } | undefined>) => {
    setBusyId(id);
    try {
      const result = await work();
      if (result?.error) toast.error(result.error);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  // ── what to show ──────────────────────────────────────────────────────────
  const { rows, openCount } = useMemo(() => {
    const matches = (t: TaskDTO) =>
      (status === "all" || (status === "open") === (t.completedAt === null)) &&
      (!typeFilter || t.type?.id === typeFilter) &&
      (!tagFilter || t.tags.some((tag) => tag.id === tagFilter));

    const children = new Map<string, TaskDTO[]>();
    for (const t of data.tasks) {
      if (t.parentId) children.set(t.parentId, [...(children.get(t.parentId) ?? []), t]);
    }

    // A parent is listed if it matches, or if one of its subtasks does (so a
    // matching subtask is never hidden just because its parent is filtered out).
    const parents = sortTasks(
      data.tasks.filter((t) => !t.parentId && (matches(t) || (children.get(t.id) ?? []).some(matches))),
      sort,
    );
    return {
      rows: parents.map((parent) => ({
        parent,
        subtasks: sortTasks((children.get(parent.id) ?? []).filter(matches), sort),
        family: children.get(parent.id) ?? [],
      })),
      openCount: data.tasks.filter((t) => t.completedAt === null).length,
    };
  }, [data.tasks, status, typeFilter, tagFilter, sort]);

  const renderTask = (task: TaskDTO, opts: { isSub: boolean; family?: TaskDTO[] }) => {
    const done = task.completedAt !== null;
    const overdue = !done && task.dueAt !== null && isPast(parseISO(task.dueAt));
    const blocked = !done && isBlocked(task);
    const busy = busyId === task.id;
    const doneSubs = opts.family?.filter((s) => s.completedAt !== null).length ?? 0;

    return (
      <li key={task.id} className={cn(opts.isSub && "ml-6")}>
        <div className="group flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
          <Checkbox
            checked={done}
            disabled={busy}
            onCheckedChange={(checked) => void act(task.id, () => setTaskDone(task.id, checked === true))}
            aria-label={`Complete task: ${task.title}`}
            className="mt-0.5"
          />
          <div className="min-w-0 flex-1">
            <p className={cn("break-words", done && "text-muted-foreground line-through")}>{task.title}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              <span
                className={cn(chip, LEVEL_TONE[task.priority])}
                title={`Priority: ${data.labels.priority[task.priority]}`}
              >
                <FlagIcon className="size-3" />
                {data.labels.priority[task.priority]}
              </span>
              <span
                className={cn(chip, LEVEL_TONE[task.urgency])}
                title={`Urgency: ${data.labels.urgency[task.urgency]}`}
              >
                <ZapIcon className="size-3" />
                {data.labels.urgency[task.urgency]}
              </span>
              {task.type && <span className={cn(chip, "bg-primary/10 text-primary")}>{task.type.name}</span>}
              {task.tags.map((tag) => (
                <span key={tag.id} className={cn(chip, "border text-muted-foreground")}>
                  #{tag.name}
                </span>
              ))}
              {task.dueAt && (
                <span className={cn(chip, "text-muted-foreground", overdue && "text-destructive")}>
                  <CalendarIcon className="size-3" />
                  {format(parseISO(task.dueAt), "d MMM")}
                  {overdue && " · overdue"}
                </span>
              )}
              {task.reminderAt && (
                <span
                  className={cn(chip, "text-muted-foreground")}
                  title={`Reminder: ${format(parseISO(task.reminderAt), "EEE d MMM, h:mm a")}`}
                >
                  <BellIcon className="size-3" />
                  {format(parseISO(task.reminderAt), "d MMM, h:mm a")}
                </span>
              )}
              {blocked && (
                <span className={cn(chip, "text-muted-foreground")} title="Waiting on another task">
                  <LockIcon className="size-3" />
                  Blocked
                </span>
              )}
              {!opts.isSub && opts.family && opts.family.length > 0 && (
                <span className={cn(chip, "text-muted-foreground")}>
                  <ListChecksIcon className="size-3" />
                  {doneSubs}/{opts.family.length}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center opacity-60 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            {!opts.isSub && !done && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => setDialog({ mode: "create", parentId: task.id })}
                aria-label={`Add subtask to: ${task.title}`}
              >
                <PlusIcon />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => setDialog({ mode: "edit", task })}
              aria-label={`Edit task: ${task.title}`}
            >
              <PencilIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              onClick={() => void act(task.id, () => deleteTask(task.id))}
              aria-label={`Delete task: ${task.title}`}
            >
              {busy ? <Loader2Icon className="animate-spin" /> : <Trash2Icon />}
            </Button>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="flex h-full flex-col gap-2">
      <form onSubmit={quickAdd} className="flex shrink-0 gap-2" noValidate>
        <Input
          value={quickTitle}
          onChange={(e) => setQuickTitle(e.target.value)}
          placeholder="Add a task…"
          maxLength={200}
          aria-label="New task"
          aria-invalid={quickError !== null}
        />
        <Button type="submit" size="sm" disabled={adding} className="shrink-0">
          {adding ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
          Add
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => setDialog({ mode: "create" })}
        >
          Details…
        </Button>
      </form>
      {quickError && (
        <p role="alert" className="-mt-1 text-xs text-destructive">
          {quickError}
        </p>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <div className="flex rounded-lg border p-0.5" role="group" aria-label="Show">
          {(["open", "done", "all"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setStatus(value)}
              aria-pressed={status === value}
              className={cn(
                "rounded-md px-2 py-0.5 text-xs capitalize",
                status === value ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {value}
            </button>
          ))}
        </div>
        <OptionSelect
          size="sm"
          className="w-auto text-xs"
          value={sort}
          onValueChange={(v) => setSort(v as SortMode)}
          options={SORT_MODES.map((mode) => ({ value: mode, label: SORT_LABEL[mode] }))}
          aria-label="Sort tasks"
        />
        {data.types.length > 0 && (
          <OptionSelect
            size="sm"
            className="w-auto text-xs"
            value={typeFilter || ALL}
            onValueChange={(v) => setTypeFilter(v === ALL ? "" : v)}
            options={[{ value: ALL, label: "All types" }, ...data.types.map((t) => ({ value: t.id, label: t.name }))]}
            aria-label="Filter by type"
          />
        )}
        {data.tags.length > 0 && (
          <OptionSelect
            size="sm"
            className="w-auto text-xs"
            value={tagFilter || ALL}
            onValueChange={(v) => setTagFilter(v === ALL ? "" : v)}
            options={[{ value: ALL, label: "All tags" }, ...data.tags.map((t) => ({ value: t.id, label: `#${t.name}` }))]}
            aria-label="Filter by tag"
          />
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          onClick={() => setManaging(true)}
          aria-label="Customise tasks"
        >
          <SettingsIcon />
        </Button>
      </div>

      {loaded && rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center text-sm text-muted-foreground">
          <ListChecksIcon className="size-5" />
          {data.tasks.length === 0
            ? "No tasks yet"
            : status === "open" && openCount === 0
              ? "All done — nice work!"
              : "Nothing matches these filters"}
        </div>
      ) : (
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {rows.map(({ parent, subtasks, family }) => (
            <Fragment key={parent.id}>
              {renderTask(parent, { isSub: false, family })}
              {subtasks.map((sub) => renderTask(sub, { isSub: true }))}
            </Fragment>
          ))}
        </ul>
      )}

      <TaskDialog state={dialog} data={data} onClose={() => setDialog({ mode: "closed" })} onChanged={load} />
      <ManageDialog open={managing} data={data} onClose={() => setManaging(false)} onChanged={load} />
    </div>
  );
}
