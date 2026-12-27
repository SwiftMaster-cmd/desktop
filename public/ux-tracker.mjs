// UI interaction tracker: every tap, screen time, JS errors, rage taps and dead taps, with no per-element wiring.
// Saved in batches through POST /local/store {op:"append"}: ns "ux-YYYY-MM-DD" (overflow "ux-YYYY-MM-DD-2".."-9"
// when a day passes the store's 256KB), key "hHH" (local hour). Only ids, counts and timings are recorded:
// never typed text, message contents, field values or money (digits are stripped from every label).
//
// One appended entry (a batch):
//   {s: session id, t: batch start (epoch ms), i: [id table], e: [[dt ms since t, code, ...], ...]}
//   c [dt,"c",id]                 tap            r [dt,"r",id,n]           rage tap (n taps within 1s)
//   d [dt,"d",id]                 dead tap (no DOM change within 600ms)
//   n [dt,"n",from,to,ms]         navigation, ms = visible time spent on `from`
//   s [dt,"s",screen,ms]          visible time on the current screen up to the page being hidden
//   e [dt,"e",kind,name,hash,src,n] JS error (kind "err") or unhandled rejection ("rej"); hash of the message; n repeats
// id/from/to/screen/src are indexes into `i`. Element ids read "screen|label|role".
// Structured events from the chat and its kit views (uxEvent): strings become indexes into `i`, numbers stay numbers.
//   t [dt,"t",ttft,total,end,files,again]  one chat turn: ms to first output (-1 none), ms total, end done|stop|error|lost|busy,
//                                           files attached, again=1 when it resends the previous message
//   a [dt,"a",what,n,of]                    chat action: stop | retry (connection bar) | choice / quick (option n of `of`) |
//                                           bottom (scroll-to-bottom button) | attach / unattach (n files)
//   v [dt,"v",view,what,...]                kit view (view = random id per view):
//      render ok(1/0) ms errors ...pieces · use piece (first used after render) · err name hash · tile i / peek i (-1 = "+N more")
//      know layer · layer i · tab i · row i · expand checks|more · ask i of · copy
// Device and speed (no per-element wiring; only model/kind words and timings):
//   h [dt,"h",dev,kind,shell,cores,mem10,w,h,dpr10]  once per page load: dev e.g. pixel-10 | iphone | linux | mac (index),
//                                           kind phone|tablet|laptop|tv, shell chrome|webview|pwa|safari|firefox|edge (index),
//                                           CPU cores, device memory GB ×10 (-1 unknown), screen CSS px, devicePixelRatio ×10
//   p [dt,"p",freezes,freezeMs,worstFreeze,slowTaps,worstTap,visibleMs]  since the previous p: main-thread freezes
//                                           (long animation frames / long tasks ≥50ms), taps whose next paint took ≥200ms
//   l [dt,"l",ttfb,domReady,load]           page load timings in ms (navigation timing)
//   o [dt,"o",how,why]                      how this page load happened: navigate|reload|back_forward|discarded
//                                           (index; discarded = the browser threw the page out for memory), why = which app code
//                                           asked for the reload (index, see reloadFor) or "outside" when nothing in the app did

export const RAGE_TAPS = 3, RAGE_MS = 1000, DEAD_MS = 600;
export const INTERACTIVE = "button,a[href],summary,label,select,input,textarea,[role=button],[role=tab],[role=link],[role=menuitem],[role=option],[role=switch],[role=checkbox],[data-view],[data-ux],[tabindex]:not([tabindex='-1'])";
// Text inside these is the user's own content (messages, notes, fields): never read it.
export const PRIVATE = "[contenteditable],input,textarea,select,.ct-msg,.ct-user,.ct-assistant,.ct-text,.ct-compose,article,li,[data-id],[data-ux-private]";
export const NO_DEAD = "input,textarea,select,[contenteditable],a[target],label,option";

export const EVENT_CODES = new Set(["t", "a", "v"]);
export const SLOW_TAP_MS = 200;
// Every reload the app itself asks for goes through here, so the next page load can say why it happened.
export function reloadFor(why, go = () => globalThis.location.reload()) {
  try { globalThis.sessionStorage?.setItem("ux-reload", String(why).replace(/[^\w:-]/g, "").slice(0, 24)); } catch {}
  go();
}
function takeReloadWhy(win) { try { const s = win?.sessionStorage, v = s?.getItem("ux-reload"); s?.removeItem("ux-reload"); return v || null; } catch { return null; } }
const word = (x) => String(x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
// Which device this is, from what the browser tells about itself. model: Android's model name via client hints (Chrome only).
export function deviceInfo(nav = globalThis.navigator, win = globalThis.window, model = "") {
  const ua = String(nav?.userAgent ?? ""), sw = win?.screen?.width ?? 0, sh = win?.screen?.height ?? 0, short = Math.min(sw, sh) || Math.min(win?.innerWidth ?? 0, win?.innerHeight ?? 0);
  const touch = (nav?.maxTouchPoints ?? 0) > 0 || Boolean(win?.matchMedia?.("(pointer:coarse)")?.matches);
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touch);
  const os = /Android/.test(ua) ? "android" : /iPhone/.test(ua) ? "iphone" : ipad ? "ipad" : /Mac OS X|Macintosh/.test(ua) ? "mac" : /Windows/.test(ua) ? "windows" : /CrOS/.test(ua) ? "chromebook" : /Linux/.test(ua) ? "linux" : "other";
  const fromUa = os === "android" ? (ua.match(/Android [\d.]+; ([^;)]+?)(?: Build\/|\))/)?.[1] ?? "") : "";
  const m = word(model || (fromUa && fromUa !== "K" ? fromUa : ""));
  const dev = m || os;
  const kind = (win?.innerWidth ?? 0) > 1920 && !touch ? "tv" : touch && short && short < 600 ? "phone" : touch && !["mac", "windows", "linux"].includes(os) ? "tablet" : "laptop";
  const shell = /; wv\)/.test(ua) || (os === "android" && /Version\/[\d.]+/.test(ua)) ? "webview"
    : win?.matchMedia?.("(display-mode: standalone)")?.matches || nav?.standalone ? "pwa"
    : /Edg\//.test(ua) ? "edge" : /Firefox\//.test(ua) ? "firefox" : /Chrome\/|CriOS/.test(ua) ? "chrome" : /Safari\//.test(ua) ? "safari" : "other";
  const num = (x, k = 1) => Number.isFinite(x) ? Math.round(x * k) : -1;
  return { dev, kind, shell, cores: num(nav?.hardwareConcurrency), mem10: num(nav?.deviceMemory, 10), w: num(sw), h: num(sh), dpr10: num(win?.devicePixelRatio, 10) };
}
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0).toString(36); };
const pad = (n) => String(n).padStart(2, "0");
export const dayNs = (d) => `ux-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hourKey = (d) => `h${pad(d.getHours())}`;

// A UI label with anything that could be data removed: digits/money become nothing, long or sentence-like text is dropped.
export function cleanLabel(text) {
  const t = String(text ?? "").replace(/[$€£¥]\s*[\d.,]*|\d[\d.,:%/]*/g, "").replace(/[\s#·•|]+/g, " ").trim();
  if (!t || t.length > 24 || t.includes("@") || t.split(" ").length > 4) return "";
  return t;
}

function roleOf(el) {
  const r = el.getAttribute?.("role"); if (r) return r;
  const tag = el.tagName?.toLowerCase() ?? "";
  if (tag === "a") return "link";
  if (tag === "input") return (el.getAttribute("type") || "text").toLowerCase();
  if (["button", "select", "textarea", "summary", "label"].includes(tag)) return tag;
  return el.closest?.(INTERACTIVE) === el ? "control" : "none";
}

const plain = (el) => (el.id ? "#" + el.id.slice(0, 24) : "") || (typeof el.className === "string" && el.className.split(" ")[0].slice(0, 24)) || el.tagName?.toLowerCase() || "?";

function labelOf(el, interactive) {
  const a = (n) => el.getAttribute?.(n);
  if (!interactive) return plain(el); // a tap on plain content: never its text
  if (a("data-ux")) return a("data-ux").slice(0, 32);
  if (a("data-view")) return "view:" + a("data-view").slice(0, 24);
  const named = cleanLabel(a("aria-label") || a("title"));
  if (named) return named;
  if (el.closest?.(PRIVATE)) {
    if (el.matches?.("input,textarea,select") && el.labels?.[0]) return cleanLabel(el.labels[0].textContent) || el.tagName.toLowerCase();
    return cleanLabel(a("name") || a("placeholder")) || plain(el);
  }
  return cleanLabel(el.textContent) || plain(el);
}

// "screen|label|role" for the nearest interactive element (or the tapped element itself).
export function elementId(target, screen) {
  const el = target?.closest?.(INTERACTIVE) ?? target;
  if (!el?.tagName) return { id: `${screen}|?|none`, el: null, interactive: false };
  const dlg = el.closest?.("dialog[open]");
  const where = dlg ? `${screen}:${dlg.id || "dialog"}` : screen;
  const interactive = el !== target || Boolean(target.matches?.(INTERACTIVE));
  return { id: `${where}|${labelOf(el, interactive)}|${roleOf(el)}`.slice(0, 80), el, interactive };
}

export function createTracker({ send, getScreen = () => "home", now = () => Date.now(), win = globalThis.window, doc = globalThis.document,
  flushMs = 60000, maxEvents = 100, deadMs = DEAD_MS, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
  const session = Math.floor(Math.random() * 36 ** 6).toString(36);
  let batch = null, queue = [], screen = null, shownAt = null, spent = 0, lastMut = 0, part = 1, sending = null, timer = null, stopped = false;
  const taps = new Map(), rage = { id: null, ev: null, last: 0 }, errs = new Map();
  const perf = { n: 0, ms: 0, max: 0, slow: 0, worst: 0, spent: 0, shown: doc?.visibilityState === "hidden" ? null : now() };
  try { part = Number(win?.localStorage?.getItem("ux-part:" + dayNs(new Date(now())))) || 1; } catch {}

  const fresh = () => ({ s: session, t: now(), i: [], e: [] });
  const ix = (s) => { batch ??= fresh(); let k = batch.i.indexOf(s); if (k < 0) k = batch.i.push(s) - 1; return k; };
  function push(code, ...rest) {
    batch ??= fresh();
    const ev = [Math.max(0, now() - batch.t), code, ...rest];
    batch.e.push(ev);
    if (batch.e.length >= maxEvents) flush(); else if (!timer) timer = setTimer(() => { timer = null; flush(); }, flushMs);
    return ev;
  }
  const visibleMs = () => spent + (shownAt == null ? 0 : now() - shownAt);

  function setScreen(name) {
    name = String(name || "home").slice(0, 32);
    if (name === screen) return;
    const t = now();
    if (screen != null) push("n", ix(screen), ix(name), Math.round(visibleMs()));
    screen = name; spent = 0; shownAt = doc?.visibilityState === "hidden" ? null : t;
  }

  function onClick(event) {
    if (stopped) return;
    const t = now(), { id, el, interactive } = elementId(event.target, screen ?? getScreen());
    const k = ix(id);
    push("c", k);
    const list = (taps.get(id) ?? []).filter((x) => t - x < RAGE_MS); list.push(t); taps.set(id, list);
    if (taps.size > 50) for (const key of taps.keys()) { if (key !== id) taps.delete(key); if (taps.size <= 25) break; }
    const multi = event.target?.closest?.("[data-multitap]"); // a box where 3 quick taps select its draft: the gesture, not rage
    if (list.length >= RAGE_TAPS && !(multi && multi.value)) {
      if (rage.id === id && rage.ev && t - rage.last < RAGE_MS && batch?.e.includes(rage.ev)) rage.ev[3] = list.length;
      else rage.ev = push("r", k, list.length);
      rage.id = id; rage.last = t;
    }
    const pointer = el && !interactive && win?.getComputedStyle ? win.getComputedStyle(el).cursor === "pointer" : false;
    if ((interactive || pointer) && el && !el.closest?.(NO_DEAD)) {
      const before = lastMut, from = screen;
      setTimer(() => { if (lastMut === before && screen === from && !stopped) push("d", ix(id)); }, deadMs);
    }
  }

  function onError(kind, err, src) {
    if (stopped) return;
    const name = String(err?.name || (typeof err === "string" ? "string" : typeof err)).slice(0, 24);
    const h = hash(err?.message ?? err ?? "");
    const at = String(src || "").replace(/^.*\//, "").replace(/[?#].*?(:\d+)/, "$1").slice(0, 48);
    const key = kind + h, prev = errs.get(key);
    if (prev && batch?.e.includes(prev)) { prev[6]++; return; }
    if (errs.size > 40) errs.clear();
    errs.set(key, push("e", kind, name, h, ix(at || "?"), 1));
  }

  // Speed since the last batch, added straight into the batch (not via push, which can itself flush).
  function perfRow() {
    const t = now(), vis = Math.round(perf.spent + (perf.shown == null ? 0 : t - perf.shown));
    if (!perf.n && !perf.slow && vis < 1000) return;
    batch ??= fresh(); batch.e.push([Math.max(0, t - batch.t), "p", perf.n, Math.round(perf.ms), Math.round(perf.max), perf.slow, Math.round(perf.worst), vis]);
    Object.assign(perf, { n: 0, ms: 0, max: 0, slow: 0, worst: 0, spent: 0, shown: perf.shown == null ? null : t });
  }
  async function flush({ keepalive = false } = {}) {
    if (timer) { clearTimer(timer); timer = null; }
    if (!stopped || keepalive) perfRow();
    if (batch?.e.length) { queue.push(batch); batch = null; }
    if (queue.length > 30) queue = queue.slice(-30);
    if (sending || !queue.length) return sending;
    sending = (async () => {
      while (queue.length) {
        const b = queue[0], d = new Date(b.t), base = dayNs(d);
        const ns = part > 1 ? `${base}-${part}` : base;
        let status;
        try { status = await send({ ns, op: "append", key: hourKey(d), value: b }, { keepalive }); } catch { status = 0; }
        if (status === 413 && part < 9) { part++; try { win?.localStorage?.setItem("ux-part:" + base, String(part)); } catch {} continue; }
        if (status && status >= 200 && status < 300 || status === 413 || status === 400) queue.shift(); // saved, or will never fit: drop
        else break; // offline / server down: keep and retry on the next flush
      }
    })().finally(() => { sending = null; });
    return sending;
  }

  function pause() { // page hidden or closing: bank the visible time on this screen and save now
    if (screen != null && shownAt != null) { spent += now() - shownAt; shownAt = null; push("s", ix(screen), Math.round(spent)); spent = 0; }
    flush({ keepalive: true });
  }
  function onVisibility() {
    if (doc.visibilityState === "hidden") { if (perf.shown != null) { perf.spent += now() - perf.shown; perf.shown = null; } pause(); }
    else { if (shownAt == null) shownAt = now(); if (perf.shown == null) perf.shown = now(); }
  }

  const listeners = [];
  const on = (target, type, fn, opts) => { if (!target?.addEventListener) return; target.addEventListener(type, fn, opts); listeners.push(() => target.removeEventListener(type, fn, opts)); };
  on(doc, "click", onClick, true);
  on(doc, "visibilitychange", onVisibility);
  on(win, "pagehide", pause);
  on(win, "error", (e) => onError("err", e.error ?? { name: "Error", message: e.message }, `${e.filename || ""}:${e.lineno || 0}:${e.colno || 0}`));
  on(win, "unhandledrejection", (e) => onError("rej", e.reason, e.reason?.stack?.split("\n").find((l) => /\.m?js/.test(l))?.match(/[\w.-]+\.m?js[^)\s]*/)?.[0] ?? ""));
  let observer = null;
  if (win?.MutationObserver && doc?.documentElement) {
    observer = new win.MutationObserver(() => { lastMut++; });
    observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  }
  setScreen(getScreen());

  // Freezes and slow taps from the browser's own timing (Chrome: long animation frames; Firefox/Safari: what they support).
  const observers = [];
  const watch = (type, fn, extra = {}) => { try { if (!win?.PerformanceObserver?.supportedEntryTypes?.includes(type)) return false; const o = new win.PerformanceObserver((l) => { if (!stopped) l.getEntries().forEach(fn); }); o.observe({ type, buffered: type === "navigation", ...extra }); observers.push(o); return true; } catch { return false; } };
  const freeze = (e) => { if (e.duration < 50) return; perf.n++; perf.ms += e.duration; perf.max = Math.max(perf.max, e.duration); };
  if (!watch("long-animation-frame", freeze)) watch("longtask", freeze);
  watch("event", (e) => { if (!/^(pointerup|click|keydown)$/.test(e.name) || e.duration < SLOW_TAP_MS) return; perf.slow++; perf.worst = Math.max(perf.worst, e.duration); }, { durationThreshold: 104 });
  let loaded = false;
  const why = takeReloadWhy(win);
  const loadRow = (e) => { if (loaded || !(e.loadEventEnd > 0)) return; loaded = true; const how = doc?.wasDiscarded ? "discarded" : String(e.type || "navigate"); push("l", Math.round(e.responseStart), Math.round(e.domContentLoadedEventEnd), Math.round(e.loadEventEnd)); push("o", ix(how), ix(how === "reload" || how === "discarded" ? why || "outside" : why || "-")); };
  if (!watch("navigation", loadRow)) on(win, "load", () => setTimer(() => { const n = win?.performance?.getEntriesByType?.("navigation")?.[0]; if (n) loadRow(n); }, 0));
  // Which device: once per page load (Chrome on Android adds the exact model, e.g. Pixel 10, a moment later).
  const deviceRow = (model) => { if (stopped) return; const d = deviceInfo(win?.navigator, win, model); push("h", ix(d.dev), ix(d.kind), ix(d.shell), d.cores, d.mem10, d.w, d.h, d.dpr10); };
  const hints = win?.navigator?.userAgentData;
  if (hints?.mobile && hints.getHighEntropyValues) hints.getHighEntropyValues(["model"]).then((v) => deviceRow(v?.model), () => deviceRow()); else deviceRow();

  // A structured event (see EVENT_CODES above): short id-like strings are indexed, numbers rounded, anything else dropped.
  function event(code, ...vals) {
    if (stopped || !EVENT_CODES.has(code)) return;
    push(code, ...vals.slice(0, 24).map((v) => typeof v === "number" ? (Number.isFinite(v) ? Math.round(v) : -1)
      : typeof v === "string" && /^[\w:-]{1,24}$/.test(v) ? ix(v) : -1));
  }

  return {
    screen: setScreen,
    event,
    flush,
    stop() { perfRow(); stopped = true; listeners.forEach((f) => f()); observer?.disconnect(); observers.forEach((o) => o.disconnect()); return flush({ keepalive: true }); },
    get pending() { return (batch?.e.length ?? 0) + queue.reduce((n, b) => n + b.e.length, 0); },
    _batch: () => batch,
  };
}

// The app's tracker: posts to the local store with the page's own session cookie.
let active = null;
export function startUxTracker(getScreen) {
  const send = (body, { keepalive } = {}) => fetch("/local/store", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive, credentials: "same-origin" }).then((r) => r.status);
  const tr = createTracker({ send, getScreen }), stop = tr.stop;
  tr.stop = () => { if (active === tr) active = null; return stop(); };
  return (active = tr);
}
// For other modules (chat, kit views): records into the running tracker, or does nothing when signed out.
export const uxEvent = (code, ...vals) => active?.event(code, ...vals);
// Kit views post [what, ...]; only these shapes get through (numbers, fixed words, kit piece names, error name + hash).
const VIEW_WORDS = { render: "n", use: "w", err: "w", tile: "n", peek: "n", know: "n", layer: "n", tab: "n", row: "n", expand: "w", ask: "n", copy: "" };
export function viewEvent(viewId, msg) {
  if (!Array.isArray(msg) || !Object.hasOwn(VIEW_WORDS, msg[0])) return false;
  const [what, ...rest] = msg, kind = VIEW_WORDS[what];
  const ok = what === "render" ? rest.length <= 23 && rest.slice(0, 3).every((v) => typeof v === "number") && rest.slice(3).every((v) => typeof v === "string")
    : rest.length <= 3 && rest.every((v) => (kind === "n" ? typeof v === "number" : typeof v === "string" || typeof v === "number"));
  if (!ok) return false;
  uxEvent("v", String(viewId).slice(0, 8), what, ...rest);
  return true;
}
