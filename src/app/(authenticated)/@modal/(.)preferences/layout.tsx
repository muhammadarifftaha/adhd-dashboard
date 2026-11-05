import { PreferencesModal } from "@components/preferences/preferences-modal";
import { UnsavedChangesProvider } from "@components/preferences/unsaved-changes";

// Opening /preferences from inside the app (a menu item, a widget's settings link)
// lands here instead of on the full page: the same content in a modal, over whatever
// you were looking at. Opened directly (typed, refreshed, shared) it is the full page.
export default function PreferencesModalLayout({ children }: { children: React.ReactNode }) {
  return (
    <UnsavedChangesProvider>
      <PreferencesModal>{children}</PreferencesModal>
    </UnsavedChangesProvider>
  );
}
