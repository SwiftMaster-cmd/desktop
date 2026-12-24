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
const inFront = async () => (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).some((c) => c.visibilityState === "visible" && c.focused) ? 1 : 0;
const meta = (n) => n.data?.nfy ?? { k: "other", sub: "" };

// Correlate transport acceptance with this worker actually showing the notification.
// Queue before posting: a locked/offline phone can report after the app reconnects.
const RECEIPTS = "notify-receipts-v1", RKEY = "/__notify-receipts";
let receiptChain = Promise.resolve();
function receiptWork(value) {
  const run = async () => {
    const cache = await caches.open(RECEIPTS).catch(() => null);
    const queued = cache ? await cache.match(RKEY).then((r) => r ? r.json() : [], () => []) : [];
    const pending = [...queued, ...(value ? [value] : [])].slice(-QMAX);
    if (cache && pending.length) await cache.put(RKEY, new Response(JSON.stringify(pending)));
    const left = [];
    for (const v of pending) {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch("/local/notify/receipt", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(v), signal: controller.signal });
        if (!r.ok) left.push(v); // authorization may recover when the owner's private connection returns
      } catch { left.push(v); }
      finally { clearTimeout(timer); }
    }
    if (cache) await (left.length ? cache.put(RKEY, new Response(JSON.stringify(left))) : cache.delete(RKEY));
  };
  return (receiptChain = receiptChain.then(run, run));
}
function receipt(data, what, front) {
  const r = data?.receipt;
  if (!r || !/^[a-zA-Z0-9-]{1,64}$/.test(r.id ?? "") || !/^[a-zA-Z0-9_-]{32,128}$/.test(r.token ?? "")) return receiptWork();
  return receiptWork({ id: r.id, token: r.token, what, front });
}
self.addEventListener("message", (event) => {
  if (event.data?.type === "flush-notification-receipts") event.waitUntil(receiptWork().catch(() => {}));
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  // Send time: a reminder's due time, otherwise arrival (web push is near-instant while the device is online).
  const sent = data.dueAt && Number.isFinite(Date.parse(data.dueAt)) ? Date.parse(data.dueAt) : Date.now();
  const [k, sub] = kindOf(data);
  event.waitUntil((async () => {
    await self.registration.showNotification(data.title || "Desktop", {
      body: data.body || "", tag: data.tag || undefined, renotify: !!data.tag && !data.quiet, silent: !!(data.quiet || data.silent), icon: "/app-icon-192.png", badge: "/app-icon-192.png",
      data: { url, nfy: { k, sub, sent }, receipt: data.receipt }, timestamp: sent,
    });
    const front = await inFront();
    await Promise.all([record([Date.now(), k, "s", -1, sub, front]).catch(() => {}), receipt(data, "shown", front).catch(() => {})]);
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
    const front = await inFront();
    const done = Promise.all([record([now, n.k, "o", ms, n.sub ?? "", front]).catch(() => {}), receipt(event.notification.data, "opened", front).catch(() => {})]);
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

// The browser rotated this device's push subscription: subscribe again with the same key and tell the laptop which one it replaces.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const old = event.oldSubscription, key = old?.options?.applicationServerKey;
    const sub = event.newSubscription ?? (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => null) : null);
    if (!sub) return;
    await fetch("/local/notify/subscribe", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: sub.toJSON(), replaces: old?.endpoint }) }).catch(() => {});
  })());
});
