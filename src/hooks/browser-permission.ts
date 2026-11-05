// The browser's notification permission, as an external store for
// `useSyncExternalStore`. `Notification.permission` can change outside React (the
// user flips it in site settings, or answers our prompt), so components subscribe
// instead of reading it once. Shared by the in-tab notification hook and the web
// push hook so both stay in step. The server snapshot is "unsupported" so SSR and
// hydration agree.

export type BrowserPermission = NotificationPermission | "unsupported";

const listeners = new Set<() => void>();

/** Call after anything that may have changed the permission (e.g. our own prompt). */
export const notifyPermissionChanged = () => listeners.forEach((listener) => listener());

export function subscribePermission(listener: () => void) {
  listeners.add(listener);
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
    listeners.delete(listener);
    if (status) status.onchange = null;
  };
}

export function getPermission(): BrowserPermission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

export const getServerPermission = (): BrowserPermission => "unsupported";
