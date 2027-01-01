// Service worker for Leodis: Outbreak.
//
// It exists for two reasons: to show the "a zombie is nearby" alert on phones that only allow
// notifications through a service worker (which includes iOS), and to receive the same warning
// as a real Web Push message when the server sends one, so a player whose screen has locked
// still hears about it.
//
// There is no asset cache here on purpose. The game is served live from one small server, and a
// stale cached client during an event would be worse than a slower first paint.

const ICON = "/play/icons/icon-192.png";
const DEFAULT_URL = "/play";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function readPayload(event) {
  if (!event.data) {
    return {};
  }
  try {
    const parsed = event.data.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return { body: event.data.text() };
  }
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const title = typeof payload.title === "string" && payload.title ? payload.title : "Leodis: Outbreak";
  const body = typeof payload.body === "string" ? payload.body : "A zombie is nearby!";
  const url = typeof payload.url === "string" && payload.url.startsWith("/") ? payload.url : DEFAULT_URL;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: ICON,
      badge: ICON,
      tag: typeof payload.tag === "string" && payload.tag ? payload.tag : "leodis-hunter-near",
      renotify: true,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data && event.notification.data.url ? event.notification.data.url : DEFAULT_URL;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).pathname.startsWith("/play")) {
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
