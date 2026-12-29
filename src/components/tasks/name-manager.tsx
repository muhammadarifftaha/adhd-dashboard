"use client";

import { useEffect, useEffectEvent, useId, useRef } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2Icon, PlusIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { saveTaskTags, saveTaskTypes } from "@components/tasks/actions";
import { useUnsavedChanges } from "@components/preferences/unsaved-changes";
import {
  TAG_NAME_MAX,
  TYPE_NAME_MAX,
  nameListChanges,
  nameListSchema,
  type NameRow,
  type NamedItem,
} from "@lib/schema/task";

// Types and tags are managed the same way; this is everything that differs.
const KINDS = {
  type: {
    title: "Type",
    schema: nameListSchema("type"),
    max: TYPE_NAME_MAX,
    example: "e.g. Work",
    save: saveTaskTypes,
  },
  tag: {
    title: "Tag",
    schema: nameListSchema("tag"),
    max: TAG_NAME_MAX,
    example: "e.g. deep-focus",
    save: saveTaskTags,
  },
} as const;

type Values = { rows: NameRow[] };

const toValues = (items: NamedItem[]): Values => ({
  rows: items.map(({ id, name }) => ({ savedId: id, name })),
});

/**
 * Your types or tags as a list of text boxes: change one to rename it, add a row, or take
 * one out. Nothing happens until Save, which applies the whole list at once. It is a
 * react-hook-form form validated by the same rules as the server, and Save stays disabled
 * until something has changed. (A task's own form can still make a type or tag on the spot.)
 */
export function NameManager({
  kind,
  items,
  onChanged,
}: {
  kind: keyof typeof KINDS;
  items: NamedItem[];
  onChanged: () => Promise<void>;
}) {
  const { title, schema, max, example, save } = KINDS[kind];
  const idPrefix = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const justSaved = useRef(false);
  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setError,
    clearErrors,
    control,
    formState: { defaultValues, errors, isDirty, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(items) });
  const { fields, append, remove } = useFieldArray({ control, name: "rows" });
  // useWatch (not watch()) so the React Compiler can still optimise this component.
  const rows = useWatch({ control, name: "rows" });

  // Rows added, changed or taken out but not saved are what closing or leaving would lose.
  useUnsavedChanges(isDirty);

  // Save is disabled once there is nothing left to save, and a new row's box is replaced by
  // the saved one, so either can lose the focus. Move it to "Add", unless you are in a box.
  useEffect(() => {
    if (isSubmitting || !justSaved.current) return;
    justSaved.current = false;
    if (!(document.activeElement instanceof HTMLInputElement)) addButton.current?.focus();
  }, [isSubmitting]);

  // The form's starting values are the list as last saved.
  const saved = (defaultValues?.rows ?? []).flatMap((row) =>
    row?.savedId ? [{ id: row.savedId, name: row.name ?? "" }] : [],
  );
  const deleting = nameListChanges(saved, rows).removed.length;

  // The list can change outside this form (a task can make a type). Show that when the page
  // sends a new list, but never over edits in progress. This looks at what the form holds
  // now, not at isDirty: the page also sends the list just after a save, and isDirty can
  // still be a render behind if you edit at that moment, which would undo the edit.
  const showLatest = useEffectEvent(() => {
    const { items: edited, removed } = nameListChanges(saved, getValues("rows"));
    if (edited.length === 0 && removed.length === 0) reset(toValues(items));
  });
  useEffect(() => {
    showLatest();
  }, [items]);

  const onSubmit = async (values: Values) => {
    const result = await save(nameListChanges(saved, values.rows));
    if ("error" in result) return setError("root.server", { type: "server", message: result.error });
    toast.success(`${title}s saved.`);
    reset(toValues(result.items));
    justSaved.current = true;
    await onChanged();
  };

  return (
    <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="flex max-w-md flex-col gap-3" noValidate>
      {fields.length === 0 ? (
        <p className="text-sm text-muted-foreground">You have no {kind}s yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {fields.map((field, index) => {
            const error = errors.rows?.[index]?.name?.message;
            const errorId = `${idPrefix}-${index}-error`;
            return (
              // A saved row keeps its key when the list is refreshed, so its box keeps the focus.
              <li key={field.savedId ?? field.id} className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={`${title} ${index + 1}`}
                    placeholder={example}
                    maxLength={max}
                    readOnly={isSubmitting}
                    aria-invalid={error !== undefined}
                    aria-describedby={error ? errorId : undefined}
                    {...register(`rows.${index}.name`, { onChange: () => clearErrors() })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0"
                    disabled={isSubmitting}
                    aria-label={`Delete ${kind} ${rows[index]?.name.trim() || index + 1}`}
                    onClick={() => {
                      clearErrors();
                      remove(index);
                      addButton.current?.focus(); // the button that had it is gone
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </div>
                {error && (
                  <p id={errorId} role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div>
        <Button
          ref={addButton}
          type="button"
          variant="outline"
          size="sm"
          disabled={isSubmitting}
          onClick={() => append({ name: "" })}
        >
          <PlusIcon />
          Add {kind}
        </Button>
      </div>

      {deleting > 0 && (
        <p className="text-sm text-muted-foreground">
          Saving will delete {deleting === 1 ? `1 ${kind}` : `${deleting} ${kind}s`}. Tasks that use{" "}
          {deleting === 1 ? "it" : "them"} are kept.
        </p>
      )}
      {errors.root?.server?.message && (
        <p role="alert" className="text-sm text-destructive">
          {errors.root.server.message}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!isDirty || isSubmitting}>
          {isSubmitting && <Loader2Icon className="animate-spin" />}
          Save {kind}s
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!isDirty || isSubmitting}
          onClick={() => reset()}
        >
          <Undo2Icon />
          Undo changes
        </Button>
      </div>
    </form>
  );
}
