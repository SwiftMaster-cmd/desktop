// Reminder notifications: opt-in on this device, and keep the laptop's schedule in sync with your
// open reminders so alerts arrive while the site is closed. Talks only to the owner-only /local/notify/*.
import { watchNotificationContext } from './notification-context.mjs';
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const b64uToBytes = (s) => { const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const deviceLabel = () => { const ua = navigator.userAgent; const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : /Windows/.test(ua) ? "Windows" : "Device"; const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : ""; return [os, br].filter(Boolean).join(" · "); };

async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration("/")) ?? navigator.serviceWorker.register("/notify-sw.js", { scope: "/" });
}

// What this device can do right now, as one state the UI can show.
export async function notificationState() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return isIOS() && !standalone() ? { state: "install", text: "On iPhone, add Desktop to your Home Screen first (Share → Add to Home Screen), then turn notifications on from there." } : { state: "unsupported", text: "This browser can't receive notifications." };
  }
  if (Notification.permission === "denied") return { state: "denied", text: "Notifications are blocked for this site. Allow them in the browser or system settings, then come back." };
  const reg = await registration().catch(() => null), sub = await reg?.pushManager.getSubscription().catch(() => null);
  if (!sub) return { state: "off", text: "Get an alert on this device when a reminder is due, even with the site closed." };
  const status = await fetch("/local/notify/status", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!status) return { state: "unreachable", text: "Notifications are on here, but the laptop can't be reached right now." };
  if (!status.devices.some((d) => d.endpoint === sub.endpoint)) {
    // Allowed here but the laptop doesn't know this subscription (iOS swapped it): re-register it, no tap needed.
    if (Notification.permission !== "granted" || !(await register(sub))) return { state: "off", text: "This device isn't registered with the laptop yet." };
  }
  return { state: "on", text: status.next ? `On. Next: “${status.next.title}” at ${new Date(status.next.dueAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.` : "On. No upcoming reminders with a due time.", status };
}

// Must run from a tap (iOS requires a direct gesture for the permission prompt).
export async function enableNotifications() {
  const reg = await registration();
  if (!reg) throw new Error("This browser can't receive notifications.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications were blocked." : "Notifications weren't allowed.");
  const status = await fetch("/local/notify/status", { cache: "no-store" }).then((r) => r.json());
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = b64uToBytes(status.publicKey);
  // A subscription made with another key (e.g. an old one) must be replaced.
  if (sub && sub.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).join() !== key.join()) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const r = await register(sub);
  if (!r) throw new Error(lastRegisterError || "The laptop didn't accept this device.");
}
// Tells the laptop about this device's subscription; names the one it replaces so the dead one stops getting pushes.
const SUB_KEY = "notify-endpoint";
let lastRegisterError = "";
async function register(sub) {
  let prev = null; try { prev = localStorage.getItem(SUB_KEY); } catch {}
  const r = await post("/local/notify/subscribe", { subscription: sub.toJSON(), label: deviceLabel(), kind: /iPhone|Android/.test(navigator.userAgent) ? "phone" : "computer", replaces: prev && prev !== sub.endpoint ? prev : undefined }).catch(() => null);
  if (!r?.ok) { lastRegisterError = (await r?.json().catch(() => ({})))?.error ?? ""; return false; }
  try { localStorage.setItem(SUB_KEY, sub.endpoint); } catch {}
  return true;
}
// On every app open: if notifications are allowed, make sure this device's current subscription is the one the laptop uses.
export async function healNotifications() {
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || Notification.permission !== "granted") return;
    const reg = await registration(), status = await fetch("/local/notify/status", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
    if (!reg || !status?.publicKey) return;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) { let prev = null; try { prev = localStorage.getItem(SUB_KEY); } catch {} if (!prev) return; // only re-create one that was on before
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(status.publicKey) }).catch(() => null); if (!sub) return; }
    if (!status.devices.some((d) => d.endpoint === sub.endpoint)) await register(sub);
    else try { localStorage.setItem(SUB_KEY, sub.endpoint); } catch {}
  } catch {}
}

export async function disableNotifications() {
  const reg = await registration(), sub = await reg?.pushManager.getSubscription();
  if (sub) { await post("/local/notify/unsubscribe", { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  try { localStorage.removeItem(SUB_KEY); } catch {} // turned off on purpose: don't re-create it on the next open
}
export const sendTestNotification = async () => {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) throw new Error("Notifications aren't enabled on this device.");
  const r = await post("/local/notify/test", { endpoint: sub.endpoint });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "Test failed.");
  return j;
};

// Replace the laptop's schedule with the current open reminders (only id, title, due time, state).
let lastSync = "";
export async function syncReminderSchedule(reminders = []) {
  const list = reminders.map((r) => ({ id: r.id, title: r.title, dueAt: r.dueAt || "", completed: !!r.completed, archived: !!r.archived, updatedAt: r.updatedAt || r.version || "" }));
  const sig = JSON.stringify(list);
  if (sig === lastSync) return;
  const r = await post("/local/notify/sync", { reminders: list }).catch(() => null);
  if (r?.ok) lastSync = sig;
}

// Notification settings: one master switch, then what to be told about. Lives in Reminders → Options and in the chat's settings.
export function notificationControl({ toast } = {}) {
  const box = document.createElement("div"); box.className = "notify-control";
  const sw = (label, sub) => {
    const row = document.createElement("label"); row.className = "notify-row";
    const t = document.createElement("span"); t.className = "notify-label"; t.textContent = label;
    if (sub) { const s = document.createElement("small"); s.textContent = sub; t.append(s); }
    const c = document.createElement("input"); c.type = "checkbox"; c.className = "ct-switch"; c.setAttribute("role", "switch"); c.setAttribute("aria-label", label);
    row.append(t, c); return { row, c, t };
  };
  const master = sw("Notifications", "Alerts on this device, even when the app is closed");
  const note = document.createElement("p"); note.className = "notify-note"; note.hidden = true;
  const prefs = document.createElement("div"); prefs.className = "notify-prefs"; prefs.hidden = true;
  const PREF_LABELS = [["workDone", "Replies", "When Claude or Codex answers"], ["workFailed", "Problems", "Stops and errors"], ["workStart", "Started", "Long runs only"], ["together", "Together", "When it's your turn"], ["people", "People", "Messages from Gabe and guests"], ["reminders", "Reminders", "When one is due"]];
  const toggles = new Map();
  for (const [k, label, sub] of PREF_LABELS) {
    const r = sw(label, sub); toggles.set(k, r.c); prefs.append(r.row);
    r.c.onchange = async () => { r.c.disabled = true; try { const x = await post("/local/notify/prefs", { [k]: r.c.checked }); if (!x.ok) throw new Error("Couldn't save that."); } catch (e) { r.c.checked = !r.c.checked; toast?.(e.message); } finally { r.c.disabled = false; } };
  }
  const test = document.createElement("button"); test.type = "button"; test.className = "notify-test"; test.textContent = "Send a test"; test.hidden = true;
  test.onclick = async () => { test.disabled = true; try { const r = await sendTestNotification(); toast?.(r.sent ? "Accepted by the push service. Device display is not confirmed yet." : "The push service refused it."); } catch (e) { toast?.(e.message); } finally { test.disabled = false; } };
  master.c.onchange = async () => {
    master.c.disabled = true;
    try { if (master.c.checked) await enableNotifications(); else await disableNotifications(); } catch (e) { toast?.(e.message); } finally { master.c.disabled = false; paint(); }
  };
  box.append(master.row, note, prefs, test);
  async function paint() {
    const s = await notificationState();
    box.dataset.state = s.state;
    const on = s.state === "on", can = ["off", "unreachable", "on"].includes(s.state);
    master.c.checked = on; master.row.hidden = !can; master.c.disabled = false;
    note.hidden = on || can && s.state === "off"; note.textContent = on || s.state === "off" ? "" : s.text;
    prefs.hidden = test.hidden = !on;
    if (s.status?.prefs) for (const [k, c] of toggles) c.checked = !!s.status.prefs[k];
  }
  paint();
  box.refresh = paint;
  return box;
}

// While this page is open and visible, tell the laptop so chat alerts don't ping a device you're already using.
let presenceTimer = null, presenceEndpoint = null, activeChat = null, lastInput = Date.now();
const INPUT_IDLE_MS = 2 * 60e3;
const flushReceipts = async () => {
  try { const reg = await navigator.serviceWorker?.getRegistration("/"); reg?.active?.postMessage({ type: "flush-notification-receipts" }); } catch {}
};
async function beat(visible = document.visibilityState === "visible") {
  try {
    presenceEndpoint ??= (await (await navigator.serviceWorker?.getRegistration("/"))?.pushManager.getSubscription())?.endpoint ?? null;
    const engaged = visible && document.hasFocus() && Date.now() - lastInput < INPUT_IDLE_MS && !!activeChat;
    if (presenceEndpoint) await post("/local/notify/presence", { endpoint: presenceEndpoint, visible: engaged, chat: activeChat?.chat ?? null, sessionId: activeChat?.sessionId ?? null });
  } catch {}
}
export function startPresence() {
  if (presenceTimer || !("serviceWorker" in navigator)) return;
  presenceTimer = setInterval(() => { if (document.visibilityState === "visible") beat(true); }, 5000);
  // Any touch, key or scroll proves you're here right now: say so at once (at most every 1.5s), so a reply never pings the phone you're holding.
  let lastTap = 0; const tap = () => { const t = Date.now(); lastInput = t; if (t - lastTap > 1500 && document.visibilityState === "visible") { lastTap = t; beat(true); } };
  for (const ev of ["pointerdown", "keydown", "touchstart", "scroll", "focus"]) addEventListener(ev, tap, { passive: true, capture: true });
  document.addEventListener("visibilitychange", () => beat());
  addEventListener("blur", () => beat(false));
  watchNotificationContext((context) => { activeChat = context; beat(); });
  addEventListener("online", () => { beat(); flushReceipts(); });
  navigator.serviceWorker.addEventListener("controllerchange", flushReceipts);
  addEventListener("pagehide", () => beat(false));
  registration().then((reg) => { reg?.update?.().catch(() => {}); flushReceipts(); }).catch(() => {});
  healNotifications(); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") healNotifications(); });
  beat();
}
startPresence();
