// TV mode: the laptop driving a big monitor (a window wider than 1080p). No sidebar, no message box,
// no panels: the newest Claude chat fills the screen and updates live, and the page reloads itself
// when the server restarts or a new build lands, so the TV never needs a tap.
// ?tv=1 forces it on, ?tv=0 off (remembered on this device), ?tv=auto goes back to width detection.
const KEY = "desktop.tv", TV_MIN_WIDTH = 1921;
const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: (v) => { try { v == null ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, v); } catch {} } };

export function tvPreference(url = new URL(location.href)) {
  const q = url.searchParams.get("tv");
  if (q === "1" || q === "on") store.set("on"); else if (q === "0" || q === "off") store.set("off"); else if (q === "auto") store.set(null);
  return store.get();
}
export const tvWanted = (pref, width) => pref === "on" || (pref !== "off" && width >= TV_MIN_WIDTH);

// The chat to show: one that is replying now, else the most recently updated (own chats only).
export function pickSession(sessions) {
  const own = (sessions ?? []).filter((s) => s && s.id && !s.external);
  own.sort((a, b) => (b.running === true) - (a.running === true) || Date.parse(b.updatedAt ?? 0) - Date.parse(a.updatedAt ?? 0));
  return own[0]?.id ?? null;
}

export function startTvMode({ fetchImpl = (...a) => fetch(...a), reload = () => location.reload(), go = (u) => location.replace(u) } = {}) {
  const url = new URL(location.href), pref = tvPreference(url);
  if (!tvWanted(pref, window.innerWidth)) return false;
  document.documentElement.dataset.tv = "1";
  if (url.searchParams.get("view") !== "claude") {
    url.searchParams.set("view", "claude"); url.searchParams.set("chat", "claude"); go(url.href); return true;
  }
  const get = (p) => fetchImpl(p, { cache: "no-store", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));

  // Follow the newest chat: switching is a plain navigation, so the real chat view renders it.
  // The chat strips ?chat/&session from the URL after reading them and keeps the open one in ct.session.
  const shown = () => { try { return localStorage.getItem("ct.session"); } catch { return null; } };
  let switching = false;
  async function follow() {
    if (switching) return;
    try {
      const { sessions = [] } = await get("/local/claude/sessions"), target = pickSession(sessions);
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
  const timers = [setInterval(follow, 5000), setInterval(watchServer, 4000), setInterval(stick, 1500), setInterval(awake, 60000)];
  setTimeout(reload, 60 * 60e3);                                    // fresh page every hour, whatever happens
  addEventListener("resize", () => { if (!tvWanted(store.get(), window.innerWidth)) reload(); });
  return { stop: () => timers.forEach(clearInterval) };
}
