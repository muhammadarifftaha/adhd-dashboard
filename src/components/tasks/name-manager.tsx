"use client";

import { useId, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2Icon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import * as z from "zod";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Label } from "@components/ui/label";
import {
  createTaskTag,
  createTaskType,
  deleteTaskTag,
  deleteTaskType,
  renameTaskTag,
  renameTaskType,
} from "@components/tasks/actions";
import { useUnsavedChanges } from "@components/preferences/unsaved-changes";
import { TAG_NAME_MAX, TYPE_NAME_MAX, tagNameSchema, typeNameSchema } from "@lib/schema/task";

type Result = Promise<{ error: string } | undefined>;

// Types and tags are managed the same way; this is everything that differs.
const KINDS = {
  type: {
    noun: "type",
    plural: "Types",
    schema: typeNameSchema,
    max: TYPE_NAME_MAX,
    example: "e.g. Work",
    create: (input: { name: string }): Result => createTaskType(input),
    rename: (id: string, input: { name: string }): Result => renameTaskType(id, input),
    remove: (id: string): Result => deleteTaskType(id),
  },
  tag: {
    noun: "tag",
    plural: "Tags",
    schema: tagNameSchema,
    max: TAG_NAME_MAX,
    example: "e.g. deep-focus",
    create: (input: { name: string }): Result => createTaskTag(input),
    rename: (id: string, input: { name: string }): Result => renameTaskTag(id, input),
    remove: (id: string): Result => deleteTaskTag(id),
  },
} as const;

type Kind = keyof typeof KINDS;
type Config = (typeof KINDS)[Kind];
type Item = { id: string; name: string };
type Values = { name: string };

const formSchema = (config: Config) => z.object({ name: config.schema });

/**
 * Add, edit and delete your own types or tags, whether or not any task uses them yet.
 * (A task's own form can still make one on the spot.) Each form is react-hook-form
 * with the same zod rule the server applies, and its button stays disabled until
 * there is something to save.
 */
export function NameManager({
  kind,
  items,
  onChanged,
  bare = false,
}: {
  kind: Kind;
  items: Item[];
  onChanged: () => Promise<void>;
  /** Drop the heading and top border when the surrounding page already supplies them. */
  bare?: boolean;
}) {
  const config = KINDS[kind];

  return (
    // On its own (the dialog) this is a titled region. Inside a page area, which is
    // already the region with this title, a second one would be announced twice.
    <section
      className={bare ? "flex flex-col gap-3" : "flex flex-col gap-3 border-t pt-3"}
      aria-label={bare ? undefined : config.plural}
    >
      {!bare && <h3 className="text-sm font-medium">{config.plural}</h3>}

      <AddForm config={config} onChanged={onChanged} />

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet. Add one above.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {items.map((item) => (
            <NameItem key={item.id} config={config} item={item} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AddForm({ config, onChanged }: { config: Config; onChanged: () => Promise<void> }) {
  const id = useId();
  const {
    register,
    handleSubmit,
    reset,
    setError,
    clearErrors,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(formSchema(config)), defaultValues: { name: "" } });
  useUnsavedChanges(isDirty); // a half-written one is lost if you leave

  const onSubmit = async (values: Values) => {
    const result = await config.create(values);
    if (result?.error) return setError("name", { type: "server", message: result.error });
    toast.success(`Added the ${config.noun} “${values.name.trim()}”.`);
    reset({ name: "" });
    await onChanged();
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex max-w-md flex-col gap-1.5" noValidate>
      <Label htmlFor={id} className="text-sm font-medium">
        New {config.noun}
      </Label>
      <div className="flex gap-2">
        <Input
          id={id}
          placeholder={config.example}
          maxLength={config.max}
          aria-invalid={errors.name !== undefined}
          {...register("name", { onChange: () => clearErrors("name") })}
        />
        <Button type="submit" size="sm" className="shrink-0" disabled={!isDirty || isSubmitting}>
          {isSubmitting ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
          Add {config.noun}
        </Button>
      </div>
      {errors.name?.message && (
        <p role="alert" className="text-sm text-destructive">
          {errors.name.message}
        </p>
      )}
    </form>
  );
}

function NameItem({
  config,
  item,
  onChanged,
}: {
  config: Config;
  item: Item;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (editing) {
    return (
      // A full row of its own, so the chips don't squeeze in beside the editor.
      <li className="basis-full">
        <div className="max-w-md">
          <EditForm config={config} item={item} onChanged={onChanged} onDone={() => setEditing(false)} />
        </div>
      </li>
    );
  }

  const remove = async () => {
    setDeleting(true);
    try {
      const result = await config.remove(item.id);
      if (result?.error) toast.error(result.error);
      await onChanged();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <li className="inline-flex items-center gap-0.5 rounded-full border bg-card py-0.5 pl-3 pr-1 text-sm">
      {item.name}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6"
        onClick={() => setEditing(true)}
        aria-label={`Edit ${config.noun} ${item.name}`}
      >
        <PencilIcon />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6"
        disabled={deleting}
        onClick={() => void remove()}
        aria-label={`Delete ${config.noun} ${item.name}`}
      >
        {deleting ? <Loader2Icon className="animate-spin" /> : <Trash2Icon />}
      </Button>
    </li>
  );
}

// Mounted only while editing, so it always starts from the item's current name.
function EditForm({
  config,
  item,
  onChanged,
  onDone,
}: {
  config: Config;
  item: Item;
  onChanged: () => Promise<void>;
  onDone: () => void;
}) {
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(formSchema(config)), defaultValues: { name: item.name } });
  useUnsavedChanges(isDirty); // an edit that hasn't been saved is lost if you leave

  const onSubmit = async (values: Values) => {
    const result = await config.rename(item.id, values);
    if (result?.error) return setError("name", { type: "server", message: result.error });
    toast.success(`Saved the ${config.noun} “${values.name.trim()}”.`);
    await onChanged();
    onDone();
  };

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      onKeyDown={(e) => e.key === "Escape" && onDone()}
      className="flex flex-col gap-1.5"
      noValidate
    >
      <div className="flex gap-2">
        <Input
          aria-label={`Edit ${config.noun}`}
          maxLength={config.max}
          aria-invalid={errors.name !== undefined}
          autoFocus
          {...register("name", { onChange: () => clearErrors("name") })}
        />
        <Button type="submit" size="sm" className="shrink-0" disabled={!isDirty || isSubmitting}>
          {isSubmitting && <Loader2Icon className="animate-spin" />}
          Save {config.noun}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onDone} disabled={isSubmitting}>
          Cancel
        </Button>
      </div>
      {errors.name?.message && (
        <p role="alert" className="text-sm text-destructive">
          {errors.name.message}
        </p>
      )}
    </form>
  );
}
