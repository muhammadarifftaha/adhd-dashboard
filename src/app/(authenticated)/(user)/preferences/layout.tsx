import type { Metadata } from "next";
import { ArrowLeftIcon } from "lucide-react";

import {
  DiscardChangesDialog,
  GuardedLink,
  UnsavedChangesProvider,
} from "@components/preferences/unsaved-changes";
import { buttonVariants } from "@components/ui/button";

export const metadata: Metadata = { title: "Preferences" };

// This is the full-page version, shown when /preferences is opened directly (a typed
// address, a refresh, a shared link). Opened from inside the app it appears as a modal
// instead: see (authenticated)/@modal.
//
// The page is a heading plus the `content` slot (a parallel route: see @content).
// `children` is the implicit slot and has nothing of its own to show here, so it is
// not rendered; default.tsx gives it an empty fallback.
export default function PreferencesLayout({
  content,
}: {
  children: React.ReactNode;
  content: React.ReactNode;
}) {
  return (
    <UnsavedChangesProvider>
      <main className="flex flex-auto flex-col items-start gap-4 px-4 py-4">
        <div className="flex w-full max-w-5xl flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold">Preferences</h1>
          {/* A real link (it navigates), dressed as a button: Base UI's Button would
              announce it as role="button". Asks first if anything is unsaved. */}
          <GuardedLink href="/" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ArrowLeftIcon />
            Back to dashboard
          </GuardedLink>
        </div>
        <div className="w-full max-w-5xl">{content}</div>
      </main>
      <DiscardChangesDialog />
    </UnsavedChangesProvider>
  );
}
