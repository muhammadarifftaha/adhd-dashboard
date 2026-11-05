// No "use client" here: this is a hook, only imported from client components
// (the notification bell), which already put it inside the client boundary.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  clearNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "@components/notifications/actions";
import type { NotificationDTO, NotificationList } from "@lib/schema/notification";

// New notifications are picked up by polling (also on tab focus). Fine for a
// reminder that already fires within ~30s of its time; swap for SSE later if
// instant push is wanted.
const POLL_MS = 15_000;

export type BrowserPermission = NotificationPermission | "unsupported";

/* ── browser permission, as an external store ──────────────────────────────
   `Notification.permission` can change outside React (the user flips it in site
   settings, or answers our prompt), so subscribe instead of reading once. The
   server snapshot is "unsupported" so SSR and hydration agree. */
const permissionListeners = new Set<() => void>();
const notifyPermissionChanged = () => permissionListeners.forEach((l) => l());

function subscribePermission(listener: () => void) {
  permissionListeners.add(listener);
  let status: PermissionStatus | undefined;
  navigator.permissions
    ?.query({ name: "notifications" })
    .then((s) => {
      status = s;
      s.onchange = listener;
    })
    .catch(() => {
      /* Permissions API unavailable: we still refresh after our own prompt. */
    });
  return () => {
    permissionListeners.delete(listener);
    if (status) status.onchange = null;
  };
}

function getPermission(): BrowserPermission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

const getServerPermission = (): BrowserPermission => "unsupported";

/* ── the hook ──────────────────────────────────────────────────────────── */

type Options = {
  /** Called when the user clicks a native browser notification. */
  onBrowserNotificationClick?: () => void;
};

export function useNotifications({ onBrowserNotificationClick }: Options = {}) {
  const [list, setList] = useState<NotificationList>({ items: [], unreadCount: 0 });
  const [loaded, setLoaded] = useState(false);
  const permission = useSyncExternalStore(
    subscribePermission,
    getPermission,
    getServerPermission,
  );

  // Ids this tab has already seen. `null` until the first load, which only
  // records what's already there: opening the app must not replay old unread
  // notifications as native pop-ups, only ones that arrive afterwards.
  const seen = useRef<Set<string> | null>(null);
  const requestId = useRef(0);

  const clickHandler = useRef(onBrowserNotificationClick);
  useEffect(() => {
    clickHandler.current = onBrowserNotificationClick;
  });

  const showBrowserNotification = useCallback((item: NotificationDTO) => {
    if (getPermission() !== "granted") return;
    try {
      // `tag` makes several open tabs collapse into one native notification
      // instead of each showing its own.
      const native = new Notification(item.title, {
        body: item.body ?? undefined,
        tag: item.id,
      });
      native.onclick = () => {
        window.focus();
        native.close();
        clickHandler.current?.();
      };
    } catch {
      // Some mobile browsers only allow notifications via a service worker.
    }
  }, []);

  // Stale-request guard, as in the dashboard widgets: a slow response from a
  // superseded load can't clobber a newer one.
  const load = useCallback(async () => {
    const id = ++requestId.current;
    const result = await listNotifications();
    if (id !== requestId.current) return;

    if (seen.current === null) {
      seen.current = new Set(result.items.map((i) => i.id));
    } else {
      for (const item of result.items) {
        if (seen.current.has(item.id)) continue;
        seen.current.add(item.id);
        if (!item.readAt) showBrowserNotification(item);
      }
    }
    setList(result);
    setLoaded(true);
  }, [showBrowserNotification]);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), POLL_MS);
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  // Optimistic updates keep the UI instant; the follow-up load reconciles.
  const markRead = useCallback(
    async (id: string) => {
      setList((prev) => {
        const target = prev.items.find((i) => i.id === id);
        if (!target || target.readAt) return prev;
        return {
          items: prev.items.map((i) =>
            i.id === id ? { ...i, readAt: new Date().toISOString() } : i,
          ),
          unreadCount: Math.max(0, prev.unreadCount - 1),
        };
      });
      await markNotificationRead(id);
      await load();
    },
    [load],
  );

  const markAllRead = useCallback(async () => {
    const now = new Date().toISOString();
    setList((prev) => ({
      items: prev.items.map((i) => (i.readAt ? i : { ...i, readAt: now })),
      unreadCount: 0,
    }));
    await markAllNotificationsRead();
    await load();
  }, [load]);

  const clearAll = useCallback(async () => {
    setList({ items: [], unreadCount: 0 });
    await clearNotifications();
    await load();
  }, [load]);

  // Must run from a user gesture (a click) or browsers ignore the prompt.
  const requestPermission = useCallback(async () => {
    if (getPermission() === "unsupported") return;
    try {
      await Notification.requestPermission();
    } finally {
      notifyPermissionChanged();
    }
  }, []);

  return {
    items: list.items,
    unreadCount: list.unreadCount,
    loaded,
    permission,
    requestPermission,
    markRead,
    markAllRead,
    clearAll,
  };
}
