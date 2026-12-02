// Reminder notifications: opt-in on this device, and keep the laptop's schedule in sync with your
// open reminders so alerts arrive while the site is closed. Talks only to the owner-only /local/notify/*.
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
  if (!status.devices.some((d) => d.endpoint === sub.endpoint)) return { state: "off", text: "This device isn't registered with the laptop yet." };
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
  const r = await post("/local/notify/subscribe", { subscription: sub.toJSON(), label: deviceLabel(), kind: /iPhone|Android/.test(navigator.userAgent) ? "phone" : "computer" });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "The laptop didn't accept this device.");
}

export async function disableNotifications() {
  const reg = await registration(), sub = await reg?.pushManager.getSubscription();
  if (sub) { await post("/local/notify/unsubscribe", { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
}
export const sendTestNotification = async () => { const r = await post("/local/notify/test"); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? "Test failed."); return j; };

// Replace the laptop's schedule with the current open reminders (only id, title, due time, state).
let lastSync = "";
export async function syncReminderSchedule(reminders = []) {
  const list = reminders.map((r) => ({ id: r.id, title: r.title, dueAt: r.dueAt || "", completed: !!r.completed, archived: !!r.archived, updatedAt: r.updatedAt || r.version || "" }));
  const sig = JSON.stringify(list);
  if (sig === lastSync) return;
  const r = await post("/local/notify/sync", { reminders: list }).catch(() => null);
  if (r?.ok) lastSync = sig;
}

// The small control that lives in Reminders → Options.
export function notificationControl({ toast } = {}) {
  const box = document.createElement("div"); box.className = "notify-control";
  const text = document.createElement("p"); text.className = "people-help";
  const row = document.createElement("div"); row.className = "notify-actions";
  const btn = (label, cls, fn) => { const b = document.createElement("button"); b.type = "button"; b.className = `button ${cls}`; b.textContent = label; b.onclick = async () => { b.disabled = true; try { await fn(); } catch (e) { toast?.(e.message); } finally { b.disabled = false; paint(); } }; return b; };
  const on = btn("Turn on notifications", "primary", async () => { await enableNotifications(); toast?.("Notifications are on for this device."); });
  const test = btn("Send a test", "secondary", async () => { const r = await sendTestNotification(); toast?.(`Sent to ${r.sent} of ${r.total} device${r.total === 1 ? "" : "s"}.`); });
  const off = btn("Turn off here", "subtle", async () => { await disableNotifications(); toast?.("Notifications are off for this device."); });
  row.append(on, test, off);
  // What to be told about (shared by all your devices).
  const prefs = document.createElement("div"); prefs.className = "notify-prefs"; prefs.hidden = true;
  const PREF_LABELS = [["reminders", "Reminders due"], ["workStart", "Claude/Codex started"], ["workDone", "Work finished"], ["workFailed", "Problems or stops"], ["together", "Together: your turn"]];
  const toggles = new Map();
  for (const [k, label] of PREF_LABELS) {
    const l = document.createElement("label"), c = document.createElement("input"); c.type = "checkbox"; c.className = "notify-pref";
    c.onchange = async () => { c.disabled = true; try { const r = await post("/local/notify/prefs", { [k]: c.checked }); if (!r.ok) throw new Error("Couldn't save that."); } catch (e) { c.checked = !c.checked; toast?.(e.message); } finally { c.disabled = false; } };
    l.append(c, document.createTextNode(" " + label)); prefs.append(l); toggles.set(k, c);
  }
  box.append(text, row, prefs);
  async function paint() {
    const s = await notificationState();
    box.dataset.state = s.state; text.textContent = s.text;
    on.hidden = !["off", "unreachable"].includes(s.state); test.hidden = off.hidden = s.state !== "on";
    prefs.hidden = s.state !== "on";
    if (s.status?.prefs) for (const [k, c] of toggles) c.checked = !!s.status.prefs[k];
  }
  paint();
  return box;
}
