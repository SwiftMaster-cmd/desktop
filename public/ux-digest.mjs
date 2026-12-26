// Digest of the ux tracker's store files (ux-YYYY-MM-DD[-N], see ux-tracker.mjs for the event format).
// Pure functions shared by scripts/ux-digest.mjs (reads the files) and the Status & Analytics "Usage" board (fetches /local/store).
// Input days: [{date:"YYYY-MM-DD", data:[storeObject, ...]}] where a store object is {hHH:[batch, ...]}.
// ops: the health-ops store (see health-ops.mjs) → one "what's stale or broken" tile across the top of the board.
// notify: the ux-notify store (see ux-notify.mjs) → per-type notification engagement and what to cut.
import { opsDigest, opsText } from "./health-ops.mjs";
import { notifyDigest, notifyText, rowText as notifyRow, waitText } from "./ux-notify.mjs";

export const SLOW_FIRST_MS = 8000, SLOW_TOTAL_MS = 90000;
// Share of visible time the page was frozen (main thread busy ≥50ms at a time): warn / bad.
export const FROZEN_WARN = 0.05, FROZEN_BAD = 0.15;
const DEV_NAMES = { iphone: "iPhone", ipad: "iPad", mac: "Mac", linux: "Laptop", windows: "Windows PC", android: "Android", chromebook: "Chromebook" };
export const deviceName = (dev, kind, shell) => {
  const base = DEV_NAMES[dev] ?? String(dev).split("-").map((w) => /^\d/.test(w) ? w : w[0]?.toUpperCase() + w.slice(1)).join(" ");
  return base + (kind === "tv" ? " · TV" : "") + (shell === "webview" ? " · kiosk" : shell === "pwa" ? " · app" : "");
};
// Per device: how smooth the page ran. sessions maps a page load to its device row.
function deviceDigest(rows) {
  const dev = new Map(), by = new Map();
  for (const ev of rows) if (ev.code === "h") dev.set(ev.s, ev.v);
  for (const ev of rows) {
    if (ev.code !== "p" && ev.code !== "l") continue;
    const h = dev.get(ev.s), key = h ? deviceName(h[0], h[1], h[2]) : "Unknown device";
    let x = by.get(key); if (!x) by.set(key, (x = { name: key, kind: h?.[1] ?? "?", cores: h?.[3] ?? -1, mem10: h?.[4] ?? -1, sessions: new Set(), freezes: 0, frozenMs: 0, worstFreeze: 0, slowTaps: 0, worstTap: 0, visibleMs: 0, loads: [] }));
    x.sessions.add(ev.s);
    if (ev.code === "p") { const [n, ms, max, slow, worst, vis] = ev.v; x.freezes += n || 0; x.frozenMs += ms || 0; x.worstFreeze = Math.max(x.worstFreeze, max || 0); x.slowTaps += slow || 0; x.worstTap = Math.max(x.worstTap, worst || 0); x.visibleMs += vis || 0; }
    else if (ev.v[2] > 0) x.loads.push(ev.v[2]);
  }
  return [...by.values()].map(({ sessions, loads, ...x }) => {
    const frozen = x.visibleMs ? Math.min(1, x.frozenMs / x.visibleMs) : null;
    return { ...x, sessions: sessions.size, frozen, loadP50: pct(loads.sort((p, q) => p - q), 0.5), tone: frozen == null ? "" : frozen >= FROZEN_BAD ? "bad" : frozen >= FROZEN_WARN || x.worstTap >= 500 ? "warn" : "" };
  }).sort((p, q) => (q.frozen ?? -1) - (p.frozen ?? -1) || q.visibleMs - p.visibleMs);
}
// Kit view events → the kit piece the person opened.
const OPENS = { tile: "board", peek: "board", know: "know", layer: "know", tab: "tabs", row: "rows", ask: "ask", copy: "code" };
const EXPANDS = { checks: "checks", more: "fold" };
export const OPENABLE = ["board", "know", "tabs", "rows", "ask", "code", "checks"];

// What the tracker does not see yet. Add a line here for every new interaction that isn't tracked, remove it once it is.
export const COVERAGE_GAPS = [
  { id: "kit:chart-select", area: "Kit views", what: "Chart bar/point taps and viz scrubbing" },
  { id: "kit:chips", area: "Kit views", what: "Chip picks (kit.chips, timeline filters)" },
  { id: "kit:compare-hold", area: "Kit views", what: "Hold to see the before side in compare" },
  { id: "kit:button", area: "Kit views", what: "kit.button taps" },
  { id: "kit:todo", area: "Kit views", what: "Todo ticks" },
  { id: "kit:tip", area: "Kit views", what: "Tooltip taps (data-tip)" },
  { id: "kit:settings", area: "Kit views", what: "View settings sheet" },
  { id: "kit:play", area: "Kit views", what: "Game controls (remote, pad, lobby, room)" },
  { id: "games", area: "Screens", what: "Game pages (/local/games)" },
  { id: "chat:pull", area: "Chat", what: "Pull or wheel up to unfold an earlier turn" },
  { id: "chat:swipe", area: "Chat", what: "Swipe gestures on the chat log" },
  { id: "chat:scroll", area: "Chat", what: "Scrolling the log and the quick row" },
  { id: "keys", area: "App", what: "Keyboard: shortcuts, tab arrows, Enter to submit" },
  { id: "scroll-depth", area: "Screens", what: "How far each screen is scrolled" },
];

const pad = (n) => String(n).padStart(2, "0");
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function dayList(end, n) { const out = []; for (let k = n - 1; k >= 0; k--) { const d = new Date(end); d.setDate(d.getDate() - k); out.push(isoDay(d)); } return out; }
const pct = (sorted, p) => sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] : null;
const bump = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const desc = (m) => [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));

// Every event in the given days, strings resolved: {date, at (epoch ms), s (session), code, v: [...values]}.
export function* events(days) {
  for (const { date, data } of days) for (const obj of data ?? []) for (const batches of Object.values(obj ?? {})) {
    if (!Array.isArray(batches)) continue;
    for (const b of batches) {
      if (!b || !Array.isArray(b.e) || !Array.isArray(b.i)) continue;
      const S = (k) => (typeof k === "number" && b.i[k] != null ? b.i[k] : "?");
      for (const e of b.e) {
        if (!Array.isArray(e)) continue;
        const [dt, code, ...r] = e, at = (b.t ?? 0) + (dt ?? 0);
        let v;
        if (code === "c" || code === "d") v = [S(r[0])];
        else if (code === "r") v = [S(r[0]), r[1]];
        else if (code === "n") v = [S(r[0]), S(r[1]), r[2]];
        else if (code === "s") v = [S(r[0]), r[1]];
        else if (code === "e") v = [r[0], r[1], r[2], S(r[3]), r[4] ?? 1];
        else if (code === "t") v = [r[0], r[1], S(r[2]), r[3], r[4]];
        else if (code === "a") v = [S(r[0]), r[1], r[2]];
        else if (code === "h") v = [S(r[0]), S(r[1]), S(r[2]), ...r.slice(3, 8)];
        else if (code === "p") v = r.slice(0, 6);
        else if (code === "l") v = r.slice(0, 3);
        else if (code === "v") { // which values were strings depends on the kind (see VIEW_WORDS in ux-tracker.mjs)
          const what = S(r[1]), rest = r.slice(2);
          v = [S(r[0]), what, ...(what === "render" ? [...rest.slice(0, 3), ...rest.slice(3).map(S)] : ["use", "err", "expand"].includes(what) ? rest.map(S) : rest)];
        }
        else continue;
        yield { date, at, s: b.s, code, v };
      }
    }
  }
}

// days: the window (1 for daily, 7 for weekly). before: earlier days, only used to tell which errors are new.
// screens: [{view, name}] — the app's tools list; screens never opened in the window are "never used".
export function digest(days, { before = [], screens = [], ops = null, notify = null, local = null, now = Date.now() } = {}) {
  const taps = new Map(), rage = new Map(), dead = new Map(), visits = new Map(), time = new Map(), errs = new Map(), actions = new Map();
  const sessions = new Set(), started = new Set(), turns = [], rendered = new Map(), opened = new Map(), views = new Map();
  let renders = 0, renderFails = 0, kitErrors = 0, tapCount = 0;
  const firstScreen = (s, name) => { if (!started.has(s)) { started.add(s); bump(visits, name); } };
  const view = (id) => { let x = views.get(id); if (!x) views.set(id, (x = { pieces: new Set(), opened: new Set() })); return x; };
  const all = [...events(days)];
  for (const ev of all) {
    const [a, b, c, d, e] = ev.v; sessions.add(ev.s);
    if (ev.code === "c") { tapCount++; bump(taps, a); }
    else if (ev.code === "r") bump(rage, a);
    else if (ev.code === "d") bump(dead, a);
    else if (ev.code === "n") { firstScreen(ev.s, a); bump(time, a, c || 0); bump(visits, b); }
    else if (ev.code === "s") { firstScreen(ev.s, a); bump(time, a, b || 0); }
    else if (ev.code === "e") { const k = `${a}:${b}:${c}@${d}`; const x = errs.get(k) ?? { kind: a, name: b, hash: c, src: d, n: 0, first: ev.date, last: ev.date }; x.n += e || 1; x.last = ev.date; errs.set(k, x); }
    else if (ev.code === "t") turns.push({ at: ev.at, first: a, total: b, end: c, files: d, again: e });
    else if (ev.code === "a") bump(actions, a);
    else if (ev.code === "v") {
      const x = view(a), what = b;
      if (what === "render") { renders++; if (ev.v[2] !== 1) renderFails++; kitErrors += ev.v[4] > 0 ? ev.v[4] : 0; for (const p of ev.v.slice(5)) if (typeof p === "string") x.pieces.add(p); }
      else if (what === "err") kitErrors++;
      else if (OPENS[what]) x.opened.add(OPENS[what]);
      else if (what === "expand" && EXPANDS[c]) x.opened.add(EXPANDS[c]);
    }
  }
  for (const x of views.values()) { for (const p of x.pieces) bump(rendered, p); for (const p of x.opened) if (x.pieces.has(p) || !x.pieces.size) bump(opened, p); }
  const seenBefore = new Set(); for (const ev of events(before)) if (ev.code === "e") seenBefore.add(`${ev.v[0]}:${ev.v[1]}:${ev.v[2]}@${ev.v[3]}`);
  const errors = desc(new Map([...errs].map(([k, x]) => [k, x.n]))).map(([k]) => ({ ...errs.get(k), isNew: !seenBefore.has(k) }));
  const firsts = turns.map((t) => t.first).filter((x) => x >= 0).sort((p, q) => p - q);
  const slow = turns.filter((t) => t.first > SLOW_FIRST_MS || t.total > SLOW_TOTAL_MS || (t.first < 0 && t.end !== "done")).sort((p, q) => (q.first < 0 ? Infinity : q.first) - (p.first < 0 ? Infinity : p.first) || q.total - p.total);
  const screenRows = [...new Set([...visits.keys(), ...time.keys()])].map((name) => ({ name, visits: visits.get(name) ?? 0, ms: time.get(name) ?? 0 })).sort((p, q) => q.ms - p.ms || q.visits - p.visits);
  const seenScreens = new Set(screenRows.map((x) => x.name));
  const elements = desc(taps).map(([id, n]) => ({ id, n }));
  return {
    days: days.map((x) => x.date), sessions: sessions.size, taps: tapCount,
    elements: { most: elements.slice(0, 10), least: elements.length > 10 ? elements.slice(-10).reverse() : [], count: elements.length },
    screens: screenRows,
    neverUsed: screens.filter((t) => !seenScreens.has(t.view)),
    errors, newErrors: errors.filter((x) => x.isNew).length, errorCount: errors.reduce((n, x) => n + x.n, 0),
    rage: desc(rage).map(([id, n]) => ({ id, n })), dead: desc(dead).map(([id, n]) => ({ id, n })),
    turns: { count: turns.length, slow: slow.slice(0, 10), slowCount: slow.length, p50: pct(firsts, 0.5), p90: pct(firsts, 0.9),
      ends: Object.fromEntries(desc(new Map(turns.reduce((m, t) => bump(m, t.end), new Map())))) },
    actions: Object.fromEntries(desc(actions)),
    kit: { renders, renderFails, errors: kitErrors,
      pieces: OPENABLE.filter((p) => rendered.get(p)).map((p) => ({ piece: p, shown: rendered.get(p), opened: Math.min(opened.get(p) ?? 0, rendered.get(p)) }))
        .sort((p, q) => q.opened / q.shown - p.opened / p.shown || q.shown - p.shown) },
    gaps: COVERAGE_GAPS,
    ops: ops ? opsDigest(ops, now) : null,
    notify: notify ? notifyDigest(notify, now) : null,
    local: local && local.series ? local : null,
    devices: deviceDigest(all),
  };
}

const sec = (ms) => ms == null ? "–" : ms < 1000 ? `${Math.round(ms)}ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s` : ms < 3600000 ? `${Math.round(ms / 60000)}m` : `${(ms / 3600000).toFixed(1)}h`;
export const fmtMs = sec;
// "screen|label|role" → "label · screen"
export const elName = (id) => { const [s, l] = String(id).split("|"); return l && l !== "?" ? `${l} · ${s}` : String(id); };
const errName = (x) => `${x.name}${x.kind === "rej" ? " (promise)" : ""} @ ${x.src}`;

// Plain-text digest for the terminal.
export function digestText(d, title) {
  const L = [`${title} · ${d.days[0]}${d.days.length > 1 ? " → " + d.days.at(-1) : ""} · ${d.sessions} sessions · ${d.taps} taps`, "", opsText(d.ops), "", notifyText(d.notify)];
  const list = (h, rows) => { L.push("", h); if (!rows.length) L.push("  none"); for (const r of rows) L.push("  " + r); };
  list("Most used elements", d.elements.most.map((x) => `${String(x.n).padStart(5)}  ${elName(x.id)}`));
  if (d.elements.least.length) list("Least used elements", d.elements.least.map((x) => `${String(x.n).padStart(5)}  ${elName(x.id)}`));
  list("Screens (time · visits)", d.screens.map((x) => `${sec(x.ms).padStart(6)}  ${String(x.visits).padStart(4)}  ${x.name}`));
  list(`Never used (${d.neverUsed.length})`, d.neverUsed.map((x) => `${x.name} (${x.view})`));
  list(`Errors (${d.errorCount}, ${d.newErrors} new)`, d.errors.map((x) => `${String(x.n).padStart(5)}  ${x.isNew ? "NEW " : "    "}${errName(x)} #${x.hash}`));
  list(`Rage taps (${d.rage.length})`, d.rage.map((x) => `${String(x.n).padStart(5)}  ${elName(x.id)}`));
  list(`Dead taps (${d.dead.length})`, d.dead.map((x) => `${String(x.n).padStart(5)}  ${elName(x.id)}`));
  const t = d.turns;
  list(`Chat turns (${t.count}; first output p50 ${sec(t.p50)}, p90 ${sec(t.p90)}; ${t.slowCount} slow)`, t.slow.map((x) => `${new Date(x.at).toLocaleString()}  first ${x.first < 0 ? "none" : sec(x.first)}  total ${sec(x.total)}  ${x.end}`));
  list(`Kit pieces opened / shown (${d.kit.renders} views, ${d.kit.renderFails} failed, ${d.kit.errors} errors)`, d.kit.pieces.map((x) => `${String(x.opened).padStart(5)} / ${String(x.shown).padEnd(5)} ${x.piece}`));
  list(`Devices (frozen share of visible time · worst tap · load)`, (d.devices ?? []).map((x) => `${x.frozen == null ? "  –" : String(Math.round(100 * x.frozen)).padStart(3) + "%"}  ${sec(x.worstTap).padStart(6)}  ${sec(x.loadP50).padStart(6)}  ${x.name} (${x.sessions} visits, ${x.freezes} freezes, ${x.slowTaps} slow taps)`));
  list(`Not tracked yet (${d.gaps.length})`, d.gaps.map((x) => `${x.area}: ${x.what}`));
  return L.join("\n");
}

// The compact board for the Status & Analytics screen. Each tile is a <details>: tapping it unfolds its detail in place
// across the full row (the grid reflows), with no overlay.
export function renderBoard(host, d, doc = host.ownerDocument) {
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const bars = (rows, max) => { const box = el("div", "uxd-bars"); for (const [label, value, n, flag] of rows) {
    const r = el("div", "uxd-bar" + (flag ? " uxd-flag" : "")); const name = el("span", "uxd-bar-name", label); name.title = label;
    const track = el("span", "uxd-track"), fill = el("i"); fill.style.width = `${max ? Math.max(3, Math.round(100 * n / max)) : 0}%`; track.append(fill);
    r.append(name, track, el("b", "", value)); box.append(r); } if (!rows.length) box.append(el("p", "muted", "None")); return box; };
  const tile = (key, label, value, sub, tone, body) => {
    const t = el("details", "uxd-tile" + (tone ? " uxd-" + tone : "")); t.dataset.ux = "usage:" + key;
    const s = el("summary"); s.append(el("span", "uxd-label", label), el("strong", "", value)); if (sub) s.append(el("small", "", sub));
    const b = el("div", "uxd-detail"); body(b); t.append(s, b); return t;
  };
  const head = (b, text) => b.append(el("h3", "", text));
  const max = (rows, k = "n") => rows.reduce((m, x) => Math.max(m, x[k]), 0);
  const grid = el("div", "uxd-board");
  const e = d.elements, t = d.turns, o = d.ops;
  const ops = tile("ops", "Stale or broken", o ? String(o.issues.length) : "–", o ? (o.issues.slice(0, 3).map((c) => c.label).join(" · ") || "all fresh") : "not recorded yet",
    o?.bad ? "bad" : o?.issues.length ? "warn" : "", (b) => {
      if (!o) { b.append(el("p", "muted", "Nothing recorded yet. The app records once an hour while it is open on the laptop or tailnet.")); return; }
      b.append(bars(o.issues.map((c) => [`${c.label} · ${c.text}`, c.days > 1 ? `${c.days} days` : "today", c.days ?? 1, c.tone === "bad"]), Math.max(1, ...o.issues.map((c) => c.days ?? 1))));
      if (o.ok.length) { head(b, "Fresh"); const ul = el("div", "uxd-chips"); for (const c of o.ok) { const s = el("span", "", c.label); s.title = c.text; ul.append(s); } b.append(ul); }
      b.append(el("p", "muted uxd-note", `${o.recorded} day${o.recorded === 1 ? "" : "s"} recorded · latest ${new Date(o.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`)); });
  ops.classList.add("uxd-wide");
  // Notifications: one row per type (sub-types under it), a bar as long as how many were shown, split into opened /
  // swiped away / ignored. Rarely opened or mostly swiped types are flagged as ones to cut.
  const n = d.notify, cut = n?.cut ?? [];
  const notify = tile("notify", "Notifications", n?.total ? `${Math.round(100 * n.openRate)}%` : "–",
    !n ? "not recorded yet" : cut.length ? "cut? " + cut.slice(0, 2).map((r) => r.label).join(" · ") : `${n.total} shown · ${n.days}d`,
    cut.some((r) => r.tone === "bad") ? "bad" : cut.length ? "warn" : "", (b) => {
      if (!n?.types.length) { b.append(el("p", "muted", n ? "None shown in the last " + n.days + " days." : "Nothing recorded yet.")); return; }
      const key = el("div", "uxd-nkey"); for (const [c, t] of [["o", "opened"], ["x", "swiped"], ["", "ignored"]]) { const s = el("span", "", t); s.prepend(el("i", c)); key.append(s); } b.append(key);
      const top = Math.max(1, ...n.types.map((t) => t.base)), box = el("div", "uxd-nrows");
      const row = (r, sub, into) => {
        const x = el("div", "uxd-nrow" + (sub ? " uxd-nsub" : "") + (r.tone ? " uxd-" + r.tone : "")); x.title = notifyRow(r);
        const bar = el("span", "uxd-stack"), fill = el("span"); fill.style.width = `${Math.max(4, Math.round(100 * r.base / top))}%`;
        for (const [c, v] of [["o", r.opened], ["x", r.dismissed]]) if (v) { const i = el("i", c); i.style.width = `${100 * v / r.base}%`; fill.append(i); }
        bar.append(fill);
        const meta = [r.wait != null && "opens in " + waitText(r.wait), r.acted && `${r.acted} acted`, r.front && `${r.front} while in app`].filter(Boolean).join(" · ");
        x.append(el("span", "uxd-bar-name", sub ? r.sub.replaceAll("-", " ") : r.label), el("b", "", `${r.opened}/${r.base}`), bar);
        if (meta) x.append(el("small", "", meta));
        into.append(x);
      };
      for (const t of n.types) { const g = el("div", "uxd-ngroup"); row(t, false, g); if (t.subs.length > 1) for (const s of t.subs) row(s, true, g); box.append(g); }
      b.append(box, el("p", "muted uxd-note", `last ${n.days} days · ${n.total} shown · ${n.opened} opened`)); });
  // Local AI (Ollama on the shared GPU PC): speed, waits, uptime and how much of the model sits on the GPU.
  const L = d.local, gpu = L?.vram?.last;
  const localTone = !L ? "" : L.up === false ? "bad" : (L.uptime?.day != null && L.uptime.day < 90) || (gpu != null && gpu < 0.9) ? "warn" : "";
  const local = tile("local", "Local AI", L?.tokPerSec?.avg != null ? `${L.tokPerSec.avg} tok/s` : L ? (L.up ? "up" : "down") : "–",
    !L ? "not recorded yet" : [L.up === false ? "offline" : L.uptime?.day != null ? `${L.uptime.day}% up` : null, gpu != null ? `${Math.round(gpu * 100)}% on GPU` : null, `${L.replies.day} today`].filter(Boolean).join(" · "),
    localTone, (b) => {
      if (!L) { b.append(el("p", "muted", "Nothing recorded yet. Each Local reply and a 5-minute health check are saved on the laptop.")); return; }
      head(b, "Speed per day (tokens/sec)"); b.append(bars(L.series.map((x) => [x.day.slice(5), x.tokPerSec != null ? String(x.tokPerSec) : "–", x.tokPerSec ?? 0]), Math.max(1, ...L.series.map((x) => x.tokPerSec ?? 0))));
      head(b, "Uptime per day"); b.append(bars(L.series.map((x) => [x.day.slice(5), x.uptime != null ? x.uptime + "%" : "–", x.uptime ?? 0, x.uptime != null && x.uptime < 90]), 100));
      head(b, "Replies"); b.append(bars(Object.entries(L.replies.byWho).map(([w, n]) => [w === "owner-local" || w === "_owner-local" ? "You" : w.split("-")[0], String(n), n]), Math.max(1, ...Object.values(L.replies.byWho))));
      b.append(el("p", "muted uxd-note", [L.model, L.firstTokenMs?.p50 != null ? `first words in ~${Math.round(L.firstTokenMs.p50 / 100) / 10}s (p50), ${Math.round((L.firstTokenMs.p90 ?? 0) / 100) / 10}s (p90)` : null, `${L.errors.week} errors this week`, `${L.uptime.checks} health checks`].filter(Boolean).join(" · ")));
    });
  const D = d.devices ?? [], worst = D[0];
  const devices = tile("devices", "Devices", worst?.frozen != null ? `${Math.round(100 * worst.frozen)}%` : D.length ? String(D.length) : "–",
    !D.length ? "not recorded yet" : worst?.frozen != null ? `frozen · ${worst.name}` : `${D.length} device${D.length === 1 ? "" : "s"}`,
    D.some((x) => x.tone === "bad") ? "bad" : D.some((x) => x.tone === "warn") ? "warn" : "", (b) => {
      if (!D.length) { b.append(el("p", "muted", "Nothing recorded yet. Each device records how smooth the page runs while it's open.")); return; }
      head(b, "Frozen share of screen time"); b.append(bars(D.map((x) => [x.name, x.frozen == null ? "–" : `${Math.round(100 * x.frozen)}%`, x.frozen ?? 0, x.tone === "bad"]), Math.max(0.2, ...D.map((x) => x.frozen ?? 0))));
      head(b, "Slowest tap"); b.append(bars(D.map((x) => [x.name, x.worstTap ? `${fmtMs(x.worstTap)} · ${x.slowTaps} slow` : "–", x.worstTap, x.worstTap >= 500]), Math.max(500, ...D.map((x) => x.worstTap))));
      b.append(el("p", "muted uxd-note", D.map((x) => `${x.name}: ${x.sessions} visit${x.sessions === 1 ? "" : "s"}, ${fmtMs(x.visibleMs)} on screen${x.loadP50 != null ? `, loads in ${fmtMs(x.loadP50)}` : ""}${x.cores > 0 ? `, ${x.cores} cores` : ""}${x.mem10 > 0 ? `, ${x.mem10 / 10} GB` : ""}`).join(" · ")));
    });
  grid.append(ops, devices, local, notify,
    tile("taps", "Taps", String(d.taps), `${d.sessions} session${d.sessions === 1 ? "" : "s"}`, "", (b) => {
      head(b, "Most used"); b.append(bars(e.most.map((x) => [elName(x.id), String(x.n), x.n]), max(e.most)));
      if (e.least.length) { head(b, "Least used"); b.append(bars(e.least.map((x) => [elName(x.id), String(x.n), x.n]), max(e.most))); } }),
    tile("screens", "Screens", String(d.screens.length), d.screens[0] ? `top: ${d.screens[0].name}` : "", "", (b) => {
      b.append(bars(d.screens.map((x) => [x.name, `${fmtMs(x.ms)} · ${x.visits}×`, x.ms]), max(d.screens, "ms"))); }),
    tile("never", "Never used", String(d.neverUsed.length), d.screens.length ? "" : "no visits yet", d.neverUsed.length ? "warn" : "", (b) => {
      const ul = el("div", "uxd-chips"); for (const x of d.neverUsed) ul.append(el("span", "", x.name)); if (!d.neverUsed.length) ul.append(el("span", "muted", "None")); b.append(ul); }),
    tile("errors", "Errors", String(d.errorCount), d.newErrors ? `${d.newErrors} new` : "", d.newErrors ? "bad" : d.errorCount ? "warn" : "", (b) => {
      b.append(bars(d.errors.map((x) => [errName(x), (x.isNew ? "new · " : "") + x.n, x.n, x.isNew]), max(d.errors))); }),
    tile("rage", "Rage · dead", `${d.rage.length} · ${d.dead.length}`, "", d.rage.length ? "bad" : d.dead.length ? "warn" : "", (b) => {
      head(b, "Rage taps"); b.append(bars(d.rage.map((x) => [elName(x.id), String(x.n), x.n]), max(d.rage)));
      head(b, "Dead taps"); b.append(bars(d.dead.map((x) => [elName(x.id), String(x.n), x.n]), max(d.dead))); }),
    tile("turns", "Slow turns", `${t.slowCount}/${t.count}`, t.p90 != null ? `p90 first ${fmtMs(t.p90)}` : "", t.slowCount ? "warn" : "", (b) => {
      b.append(bars(t.slow.map((x) => [new Date(x.at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) + " · " + x.end,
        `${x.first < 0 ? "–" : fmtMs(x.first)} / ${fmtMs(x.total)}`, x.first < 0 ? SLOW_TOTAL_MS : x.first]), Math.max(...t.slow.map((x) => x.first), SLOW_FIRST_MS))); }),
    tile("kit", "Kit opened", d.kit.pieces.length ? `${Math.round(100 * d.kit.pieces.reduce((n, x) => n + x.opened, 0) / Math.max(1, d.kit.pieces.reduce((n, x) => n + x.shown, 0)))}%` : "–",
      `${d.kit.renders} view${d.kit.renders === 1 ? "" : "s"}${d.kit.renderFails ? ` · ${d.kit.renderFails} failed` : ""}`, d.kit.renderFails ? "bad" : "", (b) => {
      b.append(bars(d.kit.pieces.map((x) => [x.piece, `${x.opened}/${x.shown}`, x.opened, x.opened === 0]), max(d.kit.pieces, "shown"))); }),
    tile("gaps", "Not tracked", String(d.gaps.length), "", "", (b) => {
      const box = el("div", "uxd-gaps"); for (const x of d.gaps) { const r = el("div"); r.append(el("span", "uxd-area", x.area), el("span", "", x.what)); box.append(r); } b.append(box); }),
  );
  host.replaceChildren(grid);
  return grid;
}
