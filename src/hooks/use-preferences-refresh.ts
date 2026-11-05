import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

// Preferences open in a modal over the dashboard, so the dashboard is still on screen
// (and still holding the old values) while you change them. Two things keep it right:
// `router.refresh()` re-reads what the server provides (the saved layout, the
// calendar options), and this event tells widgets that fetch their own data on the
// client (Tasks) to load again.
const CHANGED = "preferences:changed";

/** Returns a function to call after saving a preference: refreshes what's behind the modal. */
export function usePreferencesRefresh() {
  const router = useRouter();
  return useCallback(async () => {
    window.dispatchEvent(new Event(CHANGED));
    router.refresh();
  }, [router]);
}

/** Run `callback` whenever a preference is saved (from anywhere in the app). */
export function useOnPreferencesChanged(callback: () => void) {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });
  useEffect(() => {
    const handler = () => latest.current();
    window.addEventListener(CHANGED, handler);
    return () => window.removeEventListener(CHANGED, handler);
  }, []);
}
