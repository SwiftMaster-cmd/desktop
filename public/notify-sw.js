// Desktop notifications service worker (scope "/"). Push + tap only: it never intercepts requests,
// caches nothing and holds no data beyond the notification it is showing.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  event.waitUntil(self.registration.showNotification(data.title || "Desktop", {
    body: data.body || "", tag: data.tag || undefined, renotify: !!data.tag && !data.quiet, silent: !!data.quiet, icon: "/app-icon-192.png", badge: "/app-icon-192.png",
    data: { url }, timestamp: data.dueAt ? Date.parse(data.dueAt) : Date.now(),
  }));
});
// Tapping opens (or focuses) the app at the reminder; the app's normal sign-in still applies.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(c.url).origin === self.location.origin && "navigate" in c) { await c.focus(); c.postMessage({ type: "open-url", url }); return; }
    }
    return self.clients.openWindow(url);
  })());
});
