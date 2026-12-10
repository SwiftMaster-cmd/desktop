// Desktop notifications service worker (scope "/"). Push + tap only: it never intercepts requests and caches no pages.
// It records what happens to each notification (shown, tapped, dismissed) in /local/store ns "ux-notify" (format and
// digest in ux-notify.mjs). Only the type, timings and whether the app was in front are recorded, never titles or text.
// Events that can't be saved (signed out, offline) wait in a small Cache Storage queue and go with the next one.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Notification type from the sender's tag (local-host sends no type field): [type, sub].
//   checkin-<slot> · task-<id> (chat reply, or "working" when quiet) · together-<room> · shift-<kind> · nudge-<what> ·
//   reminder-<id> · desktop-test
function kindOf(data) {
  const tag = String(data?.tag ?? "");
  const m = /^(checkin|task|together|shift|nudge|reminder|desktop-test)(?:-(.*))?$/.exec(tag);
  if (!m) return ["other", ""];
  const [, p, rest = ""] = m, word = rest.replace(/[^a-z-]/gi, "").slice(0, 16);
  if (p === "task") return [data.quiet ? "working" : "chat", ""];
  if (p === "together") return ["chat", "together"];
  if (p === "nudge") return ["nudge", word.startsWith("line") ? "line" : word];
  if (p === "reminder") return ["reminder", ""];
  if (p === "desktop-test") return ["test", ""];
  return [p, word];
}

const QUEUE = "ux-notify-q", QKEY = "/__ux-notify-queue", QMAX = 200;
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
let chain = Promise.resolve();
async function post(day, value) {
  const r = await fetch("/local/store", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns: "ux-notify", op: "append", key: day, value }) });
  if (!r.ok) throw new Error(String(r.status));
}
// Event: [t, type, what ("s" shown, "o" tapped, "x" dismissed), ms since sent (-1 for shown), sub, app in front (1/0)].
function record(ev) {
  const run = async () => {
    const cache = await caches.open(QUEUE).catch(() => null);
    const queued = cache ? await cache.match(QKEY).then((r) => (r ? r.json() : []), () => []) : [];
    const left = [];
    for (const [day, v] of [...queued, [dayKey(new Date(ev[0])), ev]]) {
      if (left.length) { left.push([day, v]); continue; } // keep order: once one fails, the rest wait too
      try { await post(day, v); } catch { left.push([day, v]); }
    }
    if (cache && (left.length || queued.length)) await (left.length ? cache.put(QKEY, new Response(JSON.stringify(left.slice(-QMAX)))) : cache.delete(QKEY)).catch(() => {});
  };
  return (chain = chain.then(run, run));
}
const inFront = async () => (await self.clients.matchAll({ type: "window" })).some((c) => c.visibilityState === "visible" && c.focused) ? 1 : 0;
const meta = (n) => n.data?.nfy ?? { k: "other", sub: "" };

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  // Send time: a reminder's due time, otherwise arrival (web push is near-instant while the device is online).
  const sent = data.dueAt && Number.isFinite(Date.parse(data.dueAt)) ? Date.parse(data.dueAt) : Date.now();
  const [k, sub] = kindOf(data);
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || "Desktop", {
      body: data.body || "", tag: data.tag || undefined, renotify: !!data.tag && !data.quiet, silent: !!data.quiet, icon: "/app-icon-192.png", badge: "/app-icon-192.png",
      data: { url, nfy: { k, sub, sent } }, timestamp: sent,
    });
    await record([Date.now(), k, "s", -1, sub, await inFront()]).catch(() => {});
  })());
});
// Tapping opens (or focuses) the app at the reminder; the app's normal sign-in still applies. App pages get ?nfy=<type>
// so the app can record whether you then did anything there ("acted", see ux-notify.mjs).
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const n = meta(event.notification), now = Date.now(), ms = Math.max(0, now - (n.sent ?? event.notification.timestamp ?? now));
  const u = new URL(event.notification.data?.url || "/", self.location.origin);
  if (u.pathname === "/") u.searchParams.set("nfy", n.k);
  const url = u.href;
  event.waitUntil((async () => {
    const done = record([now, n.k, "o", ms, n.sub ?? "", await inFront()]).catch(() => {});
    for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) {
      if (new URL(c.url).origin === self.location.origin && "navigate" in c) { await c.focus(); c.postMessage({ type: "open-url", url }); return done; }
    }
    await self.clients.openWindow(url);
    return done;
  })());
});
// Swiped away or cleared without opening (not fired when a newer notification with the same tag replaces it).
self.addEventListener("notificationclose", (event) => {
  const n = meta(event.notification), now = Date.now();
  event.waitUntil(inFront().then((f) => record([now, n.k, "x", Math.max(0, now - (n.sent ?? now)), n.sub ?? "", f])).catch(() => {}));
});
