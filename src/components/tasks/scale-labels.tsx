"use client";

import { useId } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import * as z from "zod";

import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Label } from "@components/ui/label";
import { saveTaskLabels } from "@components/tasks/actions";
import { PreferenceArea } from "@components/preferences/preference-area";
import { useUnsavedChanges } from "@components/preferences/unsaved-changes";
import { DEFAULT_TASK_LABELS, labelScaleSchema, type TaskLabels } from "@lib/schema/task";

const SCALE_TITLE: Record<keyof TaskLabels, string> = { priority: "Priority", urgency: "Urgency" };

/** "Level 1 (lowest)", "Level 2", ... "Level 4 (highest)": the visible caption of one input. */
function levelCaption(level: number, count: number) {
  const suffix = level === 0 ? " (lowest)" : level === count - 1 ? " (highest)" : "";
  return `Level ${level + 1}${suffix}`;
}

const labelsFormSchema = z.object({ labels: labelScaleSchema });
type LabelsValues = z.input<typeof labelsFormSchema>;

/**
 * The labels of one scale's levels (priority or urgency), lowest to highest, with its
 * own Save. Priority and urgency are edited and saved independently. It is a
 * react-hook-form form validated by the same zod rule as the server, and Save stays
 * disabled until a label has actually changed. Every input has a visible caption tied
 * to it, and the set is grouped under "<Scale> labels".
 *
 * It renders its whole area (heading, description, form), because "Revert to default"
 * sits on the heading's line while the form it acts on is below: both need the one form.
 */
export function ScaleLabels({
  scale,
  labels,
  title,
  description,
  onChanged,
}: {
  scale: keyof TaskLabels;
  labels: string[];
  title: string;
  description: string;
  onChanged: () => Promise<void>;
}) {
  const idPrefix = useId();
  const defaults = DEFAULT_TASK_LABELS[scale];
  const {
    register,
    handleSubmit,
    reset,
    setValue,
    setError,
    clearErrors,
    control,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<LabelsValues>({ resolver: zodResolver(labelsFormSchema), defaultValues: { labels } });

  // Typed-over labels that aren't saved are what closing or leaving would lose.
  useUnsavedChanges(isDirty);

  // useWatch (not watch()) so the React Compiler can still optimise this component.
  const current = useWatch({ control, name: "labels" });
  const atDefaults = current.every((label, level) => label === defaults[level]);

  const onSubmit = async (values: LabelsValues) => {
    const result = await saveTaskLabels({ [scale]: values.labels });
    if (result?.error) return setError("root.server", { type: "server", message: result.error });
    toast.success(`${SCALE_TITLE[scale]} labels saved.`);
    // What was just saved is the new starting point: nothing to save again until it changes.
    reset({ labels: values.labels.map((label) => label.trim()) });
    await onChanged();
  };

  // One message for the group: a server refusal, a rule that spans the labels (they
  // must all differ), or the first problem with a single label.
  const fieldErrors = errors.labels as unknown as
    | (Array<{ message?: string } | undefined> & { message?: string; root?: { message?: string } })
    | undefined;
  const message =
    errors.root?.server?.message ??
    fieldErrors?.root?.message ??
    fieldErrors?.message ??
    (Array.isArray(fieldErrors) ? fieldErrors.find((e) => e?.message)?.message : undefined);

  return (
    <PreferenceArea
      title={title}
      description={description}
      action={
        // Puts the standard labels back in the form (it still needs saving), so it is
        // disabled when they already are the standard ones.
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          disabled={atDefaults || isSubmitting}
          onClick={() => setValue("labels", [...defaults], { shouldDirty: true })}
        >
          <Undo2Icon />
          Revert to default
        </Button>
      }
    >
    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-3" noValidate>
      <fieldset className="flex max-w-sm flex-col gap-2">
        <legend className="sr-only">{SCALE_TITLE[scale]} labels</legend>
        {current.map((_, level) => {
          const id = `${idPrefix}-${level}`;
          return (
            <div key={level} className="flex items-center gap-3">
              <Label htmlFor={id} className="w-32 shrink-0 text-xs font-normal text-muted-foreground">
                {levelCaption(level, current.length)}
              </Label>
              <Input
                id={id}
                maxLength={24}
                aria-invalid={message !== undefined}
                {...register(`labels.${level}`, { onChange: () => clearErrors() })}
              />
            </div>
          );
        })}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Changing a label only changes what you see; your tasks keep their level.
      </p>
      {message && (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={!isDirty || isSubmitting}>
          {isSubmitting && <Loader2Icon className="animate-spin" />}
          Save {scale} labels
        </Button>
      </div>
    </form>
    </PreferenceArea>
  );
}
