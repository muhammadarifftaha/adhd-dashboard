"use client";

import { useRouter } from "next/navigation";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@components/ui/dialog";
import { PreferencesNav } from "@components/preferences/nav";
import {
  DiscardChangesDialog,
  useUnsavedChangesGuard,
} from "@components/preferences/unsaved-changes";

/**
 * Preferences as a modal covering 80% of the screen. Whether it is open is decided by
 * the route (it exists only while the intercepted /preferences URL is the current
 * one), not by state here: closing it means going back to where it was opened from.
 * Closing by any route (the X, Escape, a click outside) asks first if anything is unsaved.
 */
export function PreferencesModal({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { confirmThen } = useUnsavedChangesGuard();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) confirmThen(() => router.back());
      }}
    >
      <DialogContent className="h-[80vh] w-[80vw] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-none">
        <div className="border-b px-6 py-4 pr-14">
          <DialogTitle className="text-lg">Preferences</DialogTitle>
          <DialogDescription className="sr-only">
            Your settings for the dashboard, tasks, calendar and reminders.
          </DialogDescription>
        </div>

        {/* Navigation on the left and the page on the right; on a narrow screen they stack
            and the whole body scrolls. On a wide one only the page scrolls. */}
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 md:flex-row md:gap-8 md:overflow-hidden md:p-6">
          <PreferencesNav />
          <div className="flex min-w-0 flex-1 flex-col gap-4 md:min-h-0 md:overflow-y-auto md:pr-2">
            {children}
          </div>
        </div>

        {/* Inside the modal's content, so the question is nested in it properly. */}
        <DiscardChangesDialog />
      </DialogContent>
    </Dialog>
  );
}
