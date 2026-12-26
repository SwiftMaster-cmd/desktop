import { mountWall } from "./tv-wall.mjs";
import { reloadFor } from "./ux-tracker.mjs";
// TV mode: the laptop driving a big monitor (a window wider than 1080p). No sidebar, no message box,
// no panels: the newest Claude chat fills the screen and updates live, and the page reloads itself
// when the server restarts or a new build lands, so the TV never needs a tap.
// Which device is the TV is set in the chat (kit.store "device-roles": {deviceId: "tv"|"laptop"|"phone"}).
// Order: ?tv=1/0 override (remembered) > the role picked in the chat > window wider than 1080p.
const KEY = "desktop.tv", TV_MIN_WIDTH = 1921;
const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: (v) => { try { v == null ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, v); } catch {} } };

export function tvPreference(url = new URL(location.href)) {
  const q = url.searchParams.get("tv");
  if (q === "1" || q === "on") store.set("on"); else if (q === "0" || q === "off") store.set("off"); else if (q === "auto") store.set(null);
  return store.get();
}
export const tvWanted = (pref, width, role = null) => pref === "on" || (pref !== "off" && (role ? role === "tv" : width >= TV_MIN_WIDTH));
// This browser's device id, the same one the chat uses for presence (created the same way if the chat hasn't yet).
export function deviceId() {
  try { let raw = localStorage.getItem("ct.device"); if (!raw) { raw = Math.random().toString(36).slice(2, 12); localStorage.setItem("ct.device", raw); } return "owner-" + raw; } catch { return null; }
}
const roleOf = (data, id) => { const r = data?.[id]; return ["tv", "laptop", "phone"].includes(r) ? r : null; };

// The chat to show: one that is replying now, else the most recently updated (own chats only).
export function pickSession(sessions) {
  const own = (sessions ?? []).filter((s) => s && s.id && !s.external);
  own.sort((a, b) => (b.running === true) - (a.running === true) || Date.parse(b.updatedAt ?? 0) - Date.parse(a.updatedAt ?? 0));
  return own[0]?.id ?? null;
}

export function isIdle(sessions, now = Date.now(), quietMs = 3 * 60e3) {
  const own = (sessions ?? []).filter((s) => s && !s.external);
  if (own.some((s) => s.running === true)) return false;
  const last = Math.max(0, ...own.map((s) => Date.parse(s.updatedAt ?? 0) || 0));
  return now - last > quietMs;
}
export async function startTvMode({ fetchImpl = (...a) => fetch(...a), reload = () => reloadFor("tv-role"), go = (u) => reloadFor("tv-follow", () => location.replace(u)) } = {}) {
  const url = new URL(location.href), pref = tvPreference(url), id = deviceId();
  const get = (p) => fetchImpl(p, { cache: "no-store", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  const readRole = () => get("/local/store?ns=device-roles").then((j) => roleOf(j.data, id), () => undefined);
  let role = (await readRole()) ?? null;
  // Picking a different role for this device in the chat switches this screen over without a tap.
  setInterval(async () => { const r = await readRole(); if (r !== undefined && r !== role) reload(); }, 8000);
  if (!tvWanted(pref, window.innerWidth, role)) return false;
  document.documentElement.dataset.tv = "1";
  if (url.searchParams.get("view") !== "claude") {
    url.searchParams.set("view", "claude"); url.searchParams.set("chat", "claude"); go(url.href); return true;
  }

  // Follow the newest chat: switching is a plain navigation, so the real chat view renders it.
  // The chat strips ?chat/&session from the URL after reading them and keeps the open one in ct.session.
  const shown = () => { try { return localStorage.getItem("ct.session"); } catch { return null; } };
  let switching = false;
  // Idle (nothing replying, nothing new for 3 min): the wall replaces the chat until a chat moves again.
  const wall = mountWall({ get });
  async function follow() {
    if (switching) return;
    try {
      const { sessions = [] } = await get("/local/claude/sessions"), target = pickSession(sessions);
      wall.show(isIdle(sessions));
      if (target && target !== shown()) {
        switching = true;
        const u = new URL(location.href); u.searchParams.set("view", "claude"); u.searchParams.set("chat", "claude"); u.searchParams.set("session", target); go(u.href);
      }
    } catch {}
  }
  // Server restarted (new version id) or came back after being down: reload, no conditions.
  let version = null, down = false;
  async function watchServer() {
    try {
      const s = await get("/local/status");
      if (down || (version && s.version && s.version !== version)) return reload();
      version ??= s.version ?? null;
    } catch { down = true; }
  }
  // Keep the newest reply in view and the screen awake.
  const stick = () => { for (const log of document.querySelectorAll(".ct-log")) log.scrollTop = log.scrollHeight; };
  let lock = null;
  const awake = async () => { try { if (!lock && document.visibilityState === "visible") { lock = await navigator.wakeLock?.request("screen"); lock?.addEventListener?.("release", () => (lock = null)); } } catch {} };

  follow(); watchServer(); awake();
  const timers = [setInterval(follow, 2000), setInterval(watchServer, 4000), setInterval(stick, 1500), setInterval(awake, 60000)];
  setTimeout(reload, 60 * 60e3);                                    // fresh page every hour, whatever happens
  addEventListener("resize", () => { if (!tvWanted(store.get(), window.innerWidth, role)) reload(); });
  return { stop: () => timers.forEach(clearInterval) };
}
