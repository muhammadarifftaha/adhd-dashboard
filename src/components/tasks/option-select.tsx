"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@components/ui/select";
import { cn } from "@lib/utils";

export type Option = { value: string; label: string };

type Props = {
  /** The selected option's value, or null/"" for none (shows the placeholder). */
  value: string | null;
  options: Option[];
  onValueChange: (value: string) => void;
  /** Accessible name; there is no visible <label> for these compact pickers. */
  "aria-label": string;
  placeholder?: string;
  size?: "sm" | "default";
  className?: string;
};

/**
 * The shadcn Select, fed from a plain options list. Values are strings; every call
 * site here picks from a short fixed list, so this saves repeating the
 * trigger/content/item markup (and passing `items`, which is what lets the closed
 * trigger show the selected option's label rather than its raw value).
 */
export function OptionSelect({
  value,
  options,
  onValueChange,
  placeholder,
  size = "default",
  className,
  "aria-label": ariaLabel,
}: Props) {
  return (
    <Select
      value={value || null}
      items={options}
      onValueChange={(next) => next !== null && onValueChange(next)}
    >
      <SelectTrigger aria-label={ariaLabel} size={size} className={cn("w-full min-w-0", className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
