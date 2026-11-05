import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  getPushConfig,
  removePushSubscription,
  savePushSubscription,
} from "@components/push/actions";
import {
  getPermission,
  getServerPermission,
  notifyPermissionChanged,
  subscribePermission,
} from "@hooks/browser-permission";
import type { PushConfig } from "@lib/schema/push";

// Web push, browser side (the Push API): register the service worker, subscribe
// this browser against the server's VAPID public key, and hand the subscription
// to the server so it can push to it. All of it is opt-in and only offered when
// the server has push configured and the browser supports it.

const SW_URL = "/sw.js";

const noopSubscribe = () => () => {};
const supportsPush = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// iPhone/iPad Safari only exposes web push to an app that was added to the Home
// Screen; in a normal tab there's no PushManager at all. So on iOS, outside an
// installed app, the useful thing to show is how to install it. (iPadOS reports a
// Mac user agent, so it's recognised by touch support.)
const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isInstalledApp = () =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const needsInstallToPush = () => isIos() && !isInstalledApp();

/** base64url (the VAPID public key) to the bytes `PushManager.subscribe` wants. */
function decodeKey(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Whether an existing subscription was made against this exact server key. */
function usesKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((b, i) => b === key[i]);
}

type Options = {
  /** Called when a push notification is clicked: the app should show its notifications. */
  onOpenNotifications?: () => void;
};

export function useWebPush({ onOpenNotifications }: Options = {}) {
  const supported = useSyncExternalStore(noopSubscribe, supportsPush, () => false);
  const needsInstall = useSyncExternalStore(noopSubscribe, needsInstallToPush, () => false);
  const permission = useSyncExternalStore(subscribePermission, getPermission, getServerPermission);

  const [config, setConfig] = useState<PushConfig>({ enabled: false, publicKey: null });
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openRef = useRef(onOpenNotifications);
  useEffect(() => {
    openRef.current = onOpenNotifications;
  });

  // Is web push set up on the server at all?
  useEffect(() => {
    let cancelled = false;
    void getPushConfig().then((result) => {
      if (!cancelled) setConfig(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Does this browser already have a subscription? If so, re-send it to the
  // server: it's idempotent, and it repairs a server that lost the row.
  useEffect(() => {
    if (!supported || !config.enabled) return;
    let cancelled = false;
    (async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (cancelled) return;
      if (subscription && getPermission() === "granted") {
        setSubscribed(true);
        void savePushSubscription(subscription.toJSON());
      } else {
        setSubscribed(false);
      }
    })().catch(() => {
      /* No service worker yet: not subscribed. */
    });
    return () => {
      cancelled = true;
    };
  }, [supported, config.enabled, permission]);

  // A click on a push notification while the app is open (sent by sw.js)...
  useEffect(() => {
    if (!supported) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "open-notifications") openRef.current?.();
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [supported]);

  // ...or one that opened the app from scratch, which arrives as `?notifications=1`.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("notifications") !== "1") return;
    params.delete("notifications");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
    openRef.current?.();
  }, []);

  // Must run from a click: browsers ignore a permission prompt that isn't.
  const enable = useCallback(async () => {
    if (!config.publicKey) return;
    setBusy(true);
    setError(null);
    try {
      if (getPermission() !== "granted") {
        await Notification.requestPermission();
        notifyPermissionChanged();
      }
      if (getPermission() !== "granted") return; // declined: the permission state says why

      const registration = await navigator.serviceWorker.register(SW_URL, { scope: "/" });
      await navigator.serviceWorker.ready;

      const key = decodeKey(config.publicKey);
      let subscription = await registration.pushManager.getSubscription();
      // A subscription made against a different (e.g. rotated) server key can't receive our pushes.
      if (subscription && !usesKey(subscription, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true, // required by browsers: every push shows a notification
        applicationServerKey: key,
      });

      const result = await savePushSubscription(subscription.toJSON());
      if (result?.error) {
        // The server refused it, so don't leave a subscription it doesn't know about.
        await subscription.unsubscribe().catch(() => undefined);
        setError(result.error);
        return;
      }
      setSubscribed(true);
    } catch {
      setError("Couldn't turn on push notifications in this browser.");
    } finally {
      setBusy(false);
    }
  }, [config.publicKey]);

  const disable = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        const result = await removePushSubscription(subscription.endpoint);
        // Unsubscribe locally either way: if the server still has the row it will
        // learn the endpoint is gone (410) on the next push and delete it.
        await subscription.unsubscribe();
        if (result?.error) setError(result.error);
      }
      setSubscribed(false);
    } catch {
      setError("Couldn't turn off push notifications.");
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    /** Server has push configured AND this browser can do it. */
    available: supported && config.enabled,
    /** On iOS outside an installed app: push is possible, but only after "Add to Home Screen". */
    needsInstall: needsInstall && config.enabled,
    subscribed,
    busy,
    error,
    enable,
    disable,
  };
}
