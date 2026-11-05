// Service worker for web push. Plain JavaScript, served as-is from /sw.js.
//
// It does exactly two things: show a notification when a push arrives, and bring
// the app forward when that notification is clicked. The payload (encrypted in
// transit, decrypted by the browser before it reaches us) is the JSON built by
// src/lib/push/notify.ts: { id, title, body?, url }.

self.addEventListener("install", () => {
  // Take over right away rather than waiting for every open tab to close.
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Only ever follow paths inside this app: a push payload must not be able to
// send a click to another site.
function safePath(url) {
  return typeof url === "string" && url.startsWith("/") && !url.startsWith("//") ? url : "/";
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Not JSON: fall through to a generic notification.
  }

  // A push MUST result in a visible notification (we subscribed with
  // userVisibleOnly), so always show one, even for an empty or odd payload.
  const title = typeof data.title === "string" && data.title ? data.title : "Reminder";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : undefined,
      // The notification id: if the open app also shows this notification
      // itself, the two collapse into one instead of alerting twice.
      tag: typeof data.id === "string" ? data.id : undefined,
      data: { url: safePath(data.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = safePath(event.notification.data && event.notification.data.url);

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);

      if (existing) {
        // The app is already open: focus it and tell it to show the notifications.
        await existing.focus();
        existing.postMessage({ type: "open-notifications" });
        return;
      }
      // Otherwise open it; the `?notifications=1` in the URL opens the sheet.
      await self.clients.openWindow(url);
    })(),
  );
});
