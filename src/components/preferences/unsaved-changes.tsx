"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@components/ui/alert-dialog";

// Preferences forms can hold edits that aren't saved yet (a label you've typed over,
// a type you've half-written). Anything that would throw those away (closing the
// modal, moving to another section, leaving the page) goes through here first and
// asks, in the shadcn alert dialog, whether to discard them.

type Guard = {
  /** A form reports whether it currently has unsaved edits. */
  setDirty: (id: string, dirty: boolean) => void;
  /** Whether any form has unsaved edits right now. */
  isDirty: () => boolean;
  /** Run `action` now if nothing is unsaved; otherwise ask first, and run it only if the answer is "discard". */
  confirmThen: (action: () => void) => void;
  /** The action waiting on an answer, if the question is being asked. */
  pending: (() => void) | null;
  /** Answer the question. */
  answer: (discard: boolean) => void;
};

// Outside a provider there is nothing to protect, so everything just proceeds.
const NOOP: Guard = {
  setDirty: () => {},
  isDirty: () => false,
  confirmThen: (action) => action(),
  pending: null,
  answer: () => {},
};

const UnsavedChangesContext = createContext<Guard>(NOOP);

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const dirtyIds = useRef(new Set<string>());
  const [pending, setPending] = useState<(() => void) | null>(null);

  const setDirty = useCallback((id: string, dirty: boolean) => {
    if (dirty) dirtyIds.current.add(id);
    else dirtyIds.current.delete(id);
  }, []);
  const isDirty = useCallback(() => dirtyIds.current.size > 0, []);

  const confirmThen = useCallback((action: () => void) => {
    // `() => action` because setState would otherwise call a function it is given.
    if (dirtyIds.current.size === 0) action();
    else setPending(() => action);
  }, []);

  const answer = useCallback(
    (discard: boolean) => {
      const action = pending;
      setPending(null);
      if (discard && action) {
        // They chose to throw the edits away, so whatever comes next isn't "unsaved" any more.
        dirtyIds.current.clear();
        action();
      }
    },
    [pending],
  );

  // Reloading or closing the tab is also a way to lose edits. The browser shows its
  // own generic prompt for this (the text can't be customised).
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirtyIds.current.size === 0) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const value = useMemo(
    () => ({ setDirty, isDirty, confirmThen, pending, answer }),
    [setDirty, isDirty, confirmThen, pending, answer],
  );

  return <UnsavedChangesContext.Provider value={value}>{children}</UnsavedChangesContext.Provider>;
}

/** What closing and navigation controls use: ask first if anything is unsaved. */
export const useUnsavedChangesGuard = () => useContext(UnsavedChangesContext);

/** A form calls this with its dirty state; while it's true, leaving the page asks first. */
export function useUnsavedChanges(dirty: boolean) {
  const { setDirty } = useUnsavedChangesGuard();
  const id = useId();
  useEffect(() => {
    setDirty(id, dirty);
    return () => setDirty(id, false); // a form that goes away has nothing left to lose
  }, [dirty, id, setDirty]);
}

/**
 * A link that asks before it leaves if anything is unsaved, and is a plain link otherwise.
 *
 * `hard` makes it a real page load (an ordinary anchor) instead of an in-app
 * navigation. The full-page Preferences needs this for its own section links:
 * /preferences/* is an intercepted route, so an in-app navigation to it, even from the
 * full page itself, would open the modal on top of the page instead of changing it.
 */
export function GuardedLink({
  href,
  replace,
  hard = false,
  onClick,
  prefetch,
  scroll,
  ...props
}: Omit<ComponentProps<typeof Link>, "href"> & { href: string; hard?: boolean }) {
  const router = useRouter();
  const { isDirty, confirmThen } = useUnsavedChangesGuard();

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    // Open in a new tab/window and the like leave this page alone: nothing to protect.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (!isDirty()) return; // a normal Link navigation
    event.preventDefault();
    confirmThen(() => {
      if (hard) window.location.assign(href);
      else if (replace) router.replace(href);
      else router.push(href);
    });
  };

  if (hard) return <a href={href} onClick={handleClick} {...props} />;
  return (
    <Link href={href} replace={replace} prefetch={prefetch} scroll={scroll} onClick={handleClick} {...props} />
  );
}

/**
 * The question itself. Render it once, inside the provider; put it inside a modal's
 * content when there is one, so the two dialogs are nested properly (focus and
 * Escape then go to the question first).
 */
export function DiscardChangesDialog() {
  const { pending, answer } = useUnsavedChangesGuard();

  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>
            You have changes that haven&apos;t been saved. If you leave now they will be lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => answer(true)}>
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
