// Notification engagement: what happens to each push notification, per type, so noisy or ignored ones can be cut.
// Store: /local/store ns "ux-notify", key YYYY-MM-DD, value = list of events appended by
//   - the service worker (notify-sw.js): shown, tapped, dismissed
//   - the app (this file, armAct): "acted" = after opening from a notification you tapped or typed in the app within 2 min
// Event: [t epoch ms, type, what, ms, sub, front]
//   what: s shown · o tapped (opened) · x dismissed · a acted     ms: since sent for o/x, since open for a, -1 for s
//   type: checkin · chat · working · shift · nudge · reminder · test · other     sub: e.g. shift kind, nudge "spend"/"sleep"
//   front: 1 when the app was already in front on that device (the notification told you nothing new)
export const NS = "ux-notify";
export const WINDOW_DAYS = 14, KEEP_DAYS = 120, ACT_MS = 120e3;
export const TYPES = { checkin: "Check-ins", chat: "Chat replies", working: "Chat working", shift: "Shift alerts", nudge: "Nudges", reminder: "Reminders", test: "Tests", other: "Other" };
// A type is a cut candidate once it has been shown this often in the window and is rarely opened / often swiped away.
export const MIN_SHOWN = 5, LOW_OPEN = 0.2, HIGH_DISMISS = 0.6;

const pad = (n) => String(n).padStart(2, "0");
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((p, q) => p - q), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// store: the ux-notify store object. Uses the WINDOW_DAYS days up to `now`.
export function notifyDigest(store, now = Date.now()) {
  const from = new Date(now); from.setDate(from.getDate() - (WINDOW_DAYS - 1)); const first = isoDay(from);
  const days = Object.keys(store ?? {}).filter((k) => /^\d{4}-\d\d-\d\d$/.test(k) && k >= first && Array.isArray(store[k])).sort();
  if (!Object.keys(store ?? {}).some((k) => /^\d{4}-\d\d-\d\d$/.test(k))) return null;
  const by = new Map();
  const row = (k, sub) => { const id = sub ? `${k}:${sub}` : k; let r = by.get(id); if (!r) by.set(id, (r = { id, type: k, sub: sub || "", shown: 0, opened: 0, dismissed: 0, acted: 0, front: 0, waits: [] })); return r; };
  for (const d of days) for (const e of store[d]) {
    if (!Array.isArray(e)) continue;
    const [, k0, what, ms, sub, front] = e, k = Object.hasOwn(TYPES, k0) ? k0 : "other";
    for (const r of sub ? [row(k), row(k, String(sub).slice(0, 16))] : [row(k)]) {
      if (what === "s") { r.shown++; if (front === 1) r.front++; }
      else if (what === "o") { r.opened++; if (Number.isFinite(ms) && ms >= 0) r.waits.push(ms); }
      else if (what === "x") r.dismissed++;
      else if (what === "a") r.acted++;
    }
  }
  const out = [...by.values()].map((r) => {
    const base = Math.max(r.shown, r.opened + r.dismissed); // a lost "shown" (offline) must not push rates past 100%
    const openRate = base ? r.opened / base : 0, dismissRate = base ? r.dismissed / base : 0;
    const ignored = Math.max(0, base - r.opened - r.dismissed);
    const tone = base < MIN_SHOWN ? "" : dismissRate >= HIGH_DISMISS ? "bad" : openRate < LOW_OPEN ? "warn" : "";
    const { waits, ...rest } = r;
    return { ...rest, label: TYPES[r.type] + (r.sub ? ` · ${r.sub.replaceAll("-", " ")}` : ""), base, ignored, openRate, dismissRate, wait: median(waits), tone };
  });
  const types = out.filter((r) => !r.sub).sort((a, b) => b.base - a.base || a.label.localeCompare(b.label));
  const subs = out.filter((r) => r.sub);
  for (const t of types) t.subs = subs.filter((s) => s.type === t.type).sort((a, b) => b.base - a.base);
  const total = types.reduce((n, t) => n + t.base, 0), opened = types.reduce((n, t) => n + t.opened, 0);
  const cut = [...types, ...types.flatMap((t) => (t.subs.length > 1 ? t.subs : []))].filter((r) => r.tone).sort((a, b) => (b.tone === "bad") - (a.tone === "bad") || a.openRate - b.openRate || b.base - a.base);
  return { days: WINDOW_DAYS, recorded: days.length, total, opened, openRate: total ? opened / total : 0, types, cut };
}

const pc = (x) => `${Math.round(100 * x)}%`;
const wait = (ms) => ms == null ? "–" : ms < 60e3 ? `${Math.round(ms / 1000)}s` : ms < 36e5 ? `${Math.round(ms / 60e3)}m` : `${(ms / 36e5).toFixed(1)}h`;
export const waitText = wait;
export const rowText = (r) => `${r.opened}/${r.base} opened · ${r.dismissed} swiped · ${r.ignored} ignored${r.wait != null ? ` · opens in ${wait(r.wait)}` : ""}${r.acted ? ` · ${r.acted} acted` : ""}${r.front ? ` · ${r.front} while in app` : ""}`;

export function notifyText(n) {
  if (!n) return "Notifications\n  not recorded yet";
  const L = [`Notifications (${n.days} days: ${n.total} shown, ${pc(n.openRate)} opened)`];
  if (!n.types.length) L.push("  none shown");
  for (const t of n.types) {
    L.push(`  ${t.tone === "bad" ? "CUT " : t.tone ? "cut?" : "    "} ${t.label}: ${rowText(t)}`);
    if (t.subs.length > 1) for (const s of t.subs) L.push(`  ${s.tone === "bad" ? "CUT " : s.tone ? "cut?" : "    "}   ${s.sub}: ${rowText(s)}`);
  }
  return L.join("\n");
}

// App side. Record one event through the page's own session (laptop/tailnet); failures are dropped quietly.
export function recordEvent(ev, fetchImpl = fetch) {
  return fetchImpl("/local/store", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ns: NS, op: "append", key: isoDay(new Date(ev[0])), value: ev }) }).catch(() => {});
}
// Opened from a notification of `type`: the first tap or key within ACT_MS counts as acting on it. Returns a cancel.
export function armAct(type, { target = globalThis, fetchImpl = fetch, now = Date.now } = {}) {
  const k = Object.hasOwn(TYPES, type) ? type : "other", t0 = now();
  const off = () => { clearTimeout(timer); for (const ev of ["pointerdown", "keydown"]) target.removeEventListener(ev, hit, true); };
  const hit = () => { off(); const t = now(); if (t - t0 <= ACT_MS) recordEvent([t, k, "a", t - t0, "", 1], fetchImpl); };
  const timer = setTimeout(off, ACT_MS);
  for (const ev of ["pointerdown", "keydown"]) target.addEventListener(ev, hit, { capture: true, passive: true });
  return off;
}
// Takes ?nfy=<type> off the address (the service worker adds it when a notification opens an app page).
export function takeParam(href) {
  const u = new URL(href), k = u.searchParams.get("nfy");
  if (k == null) return { type: null, href };
  u.searchParams.delete("nfy");
  return { type: k, href: u.href };
}
// Days older than KEEP_DAYS, to delete (the store file is capped at 256KB).
export const oldKeys = (store, now = Date.now()) => { const d = new Date(now); d.setDate(d.getDate() - KEEP_DAYS); const cut = isoDay(d); return Object.keys(store ?? {}).filter((k) => /^\d{4}-\d\d-\d\d$/.test(k) && k < cut); };
