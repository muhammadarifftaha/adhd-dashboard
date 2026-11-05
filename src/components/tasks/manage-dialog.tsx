"use client";

import { useState, type SubmitEvent } from "react";
import { Loader2Icon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@components/ui/dialog";
import { deleteTaskTag, deleteTaskType, saveTaskLabels } from "@components/tasks/actions";
import {
  DEFAULT_TASK_LABELS,
  type TaskData,
  type TaskLabels,
} from "@lib/schema/task";

type Props = {
  open: boolean;
  data: TaskData;
  onClose: () => void;
  onChanged: () => Promise<void>;
};

export function ManageDialog({ open, data, onClose, onChanged }: Props) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Customise tasks</DialogTitle>
          <DialogDescription>
            Rename the priority and urgency levels, and tidy up your types and tags.
          </DialogDescription>
        </DialogHeader>
        {open && <LevelNames labels={data.labels} onChanged={onChanged} />}
        {open && <NameList title="Types" items={data.types} remove={deleteTaskType} onChanged={onChanged} />}
        {open && <NameList title="Tags" items={data.tags} remove={deleteTaskTag} onChanged={onChanged} />}
      </DialogContent>
    </Dialog>
  );
}

function LevelNames({ labels, onChanged }: { labels: TaskLabels; onChanged: () => Promise<void> }) {
  const [draft, setDraft] = useState<TaskLabels>(labels);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = (scale: keyof TaskLabels, level: number, value: string) =>
    setDraft((d) => ({ ...d, [scale]: d[scale].map((n, i) => (i === level ? value : n)) }));

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const result = await saveTaskLabels(draft);
      if (result?.error) return setError(result.error);
      toast.success("Names saved.");
      await onChanged();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-3" noValidate>
      <div className="grid grid-cols-2 gap-3">
        {(["priority", "urgency"] as const).map((scale) => (
          <fieldset key={scale} className="flex flex-col gap-1.5">
            <legend className="mb-1 text-sm font-medium capitalize">{scale}</legend>
            {draft[scale].map((name, level) => (
              <Input
                key={level}
                value={name}
                onChange={(e) => set(scale, level, e.target.value)}
                maxLength={24}
                aria-label={`${scale} level ${level + 1} name`}
              />
            ))}
          </fieldset>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Lowest to highest. Renaming only changes what you see; your tasks keep their level.
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving && <Loader2Icon className="animate-spin" />}
          Save names
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(DEFAULT_TASK_LABELS)}>
          Reset to defaults
        </Button>
      </div>
    </form>
  );
}

function NameList({
  title,
  items,
  remove,
  onChanged,
}: {
  title: string;
  items: { id: string; name: string }[];
  remove: (id: string) => Promise<{ error: string } | undefined>;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const handle = async (id: string) => {
    setBusy(id);
    try {
      const result = await remove(id);
      if (result?.error) toast.error(result.error);
      await onChanged();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-1.5 border-t pt-3" aria-label={title}>
      <h3 className="text-sm font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet — they&apos;re created as you add tasks.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <li key={item.id} className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pl-2.5 pr-1 text-sm">
              {item.name}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-6"
                disabled={busy === item.id}
                onClick={() => void handle(item.id)}
                aria-label={`Delete ${title === "Types" ? "type" : "tag"} ${item.name}`}
              >
                {busy === item.id ? <Loader2Icon className="animate-spin" /> : <Trash2Icon />}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
