import { useId } from "react";

/**
 * A titled area of a preferences page: a heading, a line saying what it's for, and the
 * controls, with a rule between one area and the next (no card). `action` sits on the
 * heading's line, at the far end, for something that applies to the whole area, such as
 * "Revert to default".
 */
export function PreferenceArea({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t pt-6 first:border-t-0 first:pt-0"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={headingId} className="text-base font-medium">
            {title}
          </h3>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
