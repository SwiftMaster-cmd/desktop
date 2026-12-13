// The guest's notification button: one bell in the chat corner. On iPhone, pushes need the page on the Home Screen first.
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const post = (p, b) => fetch(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) }).then(async (r) => ({ ok: r.ok, ...(await r.json().catch(() => ({}))) }));
const ios = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const reg = () => navigator.serviceWorker.register("/door/sw.js", { scope: "/door/" });

async function state() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return ios() && !standalone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await (await reg()).pushManager.getSubscription();
  if (!sub) return "off";
  const r = await post("/door/api/push/check", { endpoint: sub.endpoint });
  return r.on ? "on" : "off";
}

export function mountBell(parent) {
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "door-bell"; btn.setAttribute("aria-label", "Notifications");
  btn.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
  const tip = document.createElement("div"); tip.className = "door-bell-tip"; tip.hidden = true;
  const head = parent.querySelector(".pc-head"); // sits at the end of the chat header, after any Stop button
  if (head) head.append(btn); else parent.append(btn);
  parent.append(tip);
  let s = "off", tipTimer = null;
  const say = (text) => { tip.textContent = text; tip.hidden = false; clearTimeout(tipTimer); tipTimer = setTimeout(() => { tip.hidden = true; }, 6000); };
  const paint = async () => { s = await state().catch(() => "off"); btn.dataset.state = s; btn.title = s === "on" ? "Notifications on" : "Turn on notifications"; };
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      if (s === "install") say("On iPhone: tap Share → Add to Home Screen, open it from there, then tap the bell.");
      else if (s === "unsupported") say("This browser can't get notifications.");
      else if (s === "denied") say("Notifications are blocked. Allow them in Settings, then tap again.");
      else if (s === "on") {
        const sub = await (await reg()).pushManager.getSubscription();
        if (sub) { await post("/door/api/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
        say("Notifications off.");
      } else {
        if (await Notification.requestPermission() !== "granted") { say("Notifications weren't allowed."); return; }
        const { key } = await fetch("/door/api/push/key", { cache: "no-store" }).then((r) => r.json());
        const r = await reg(); await navigator.serviceWorker.ready;
        let sub = await r.pushManager.getSubscription();
        sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
        const d = await post("/door/api/push/subscribe", { subscription: sub.toJSON() });
        say(d.ok ? "Notifications on. You'll get new messages here." : d.error || "Couldn't turn them on.");
      }
    } catch (e) { say(e.message || "Couldn't change notifications."); }
    finally { btn.disabled = false; paint(); }
  };
  // While this chat is open and visible, tell the laptop so it doesn't ping the phone you're holding.
  const seen = () => { if (document.visibilityState === "visible") post("/door/api/push/seen", {}).catch(() => {}); };
  setInterval(seen, 15000); document.addEventListener("visibilitychange", seen); seen();
  paint();
  return { refresh: paint };
}
