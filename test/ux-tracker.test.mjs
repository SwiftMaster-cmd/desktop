import test from "node:test";
import assert from "node:assert/strict";
import * as DEV from "../public/ux-tracker.mjs";
import { createTracker, elementId, cleanLabel, dayNs, hourKey, INTERACTIVE, PRIVATE, NO_DEAD } from "../public/ux-tracker.mjs";

// Minimal DOM stand-ins: an element answers closest()/matches() for the tracker's own selectors from flags.
const el = (tag, { attrs = {}, text = "", interactive = true, priv = false, noDead = false, id = "", cls = "" } = {}) => {
  const e = { tagName: tag.toUpperCase(), id, className: cls, textContent: text, getAttribute: (n) => attrs[n] ?? null,
    closest: (s) => s === INTERACTIVE ? (interactive ? e : null) : s === PRIVATE ? (priv ? e : null) : s === NO_DEAD ? (noDead ? e : null) : null,
    matches: (s) => s === INTERACTIVE ? interactive : false };
  return e;
};
function rig({ status = 200 } = {}) {
  let t = Date.UTC(2026, 11, 7, 15, 0, 0), timers = [], sent = [], handlers = {}, wh = {};
  const doc = { visibilityState: "visible", documentElement: {}, addEventListener: (k, f) => (handlers[k] = f), removeEventListener() {} };
  const win = { addEventListener: (k, f) => (wh[k] = f), removeEventListener() {}, getComputedStyle: () => ({ cursor: "auto" }) };
  const tr = createTracker({ doc, win, getScreen: () => "home", now: () => t, flushMs: 60000,
    send: async (body) => { sent.push(body); return typeof status === "function" ? status(body) : status; },
    setTimer: (f, ms) => { const x = { f, at: t + ms }; timers.push(x); return x; }, clearTimer: (x) => { timers = timers.filter((y) => y !== x); } });
  const advance = (ms) => { t += ms; for (const x of timers.filter((y) => y.at <= t).sort((a, b) => a.at - b.at)) { timers = timers.filter((y) => y !== x); x.f(); } };
  const tap = (target) => handlers.click({ target });
  return { tr, sent, tap, advance, doc, handlers, wh, get now() { return t; } };
}
// Device/speed rows (h, p, l) have their own tests below.
const events = (b) => b.e.filter(([, c]) => !["h", "p", "l"].includes(c)).map(([, c, ...r]) => [c, ...r.map((x, k) => (typeof x === "number" && ["c", "d", "r"].includes(c) && k === 0) || (c === "n" && k < 2) || (c === "s" && k === 0) ? b.i[x] : x)]);

test("labels drop digits, money, emails and sentences", () => {
  assert.equal(cleanLabel("Send"), "Send");
  assert.equal(cleanLabel("Pay $20.50"), "Pay");
  assert.equal(cleanLabel("3 new"), "new");
  assert.equal(cleanLabel("me@x.com"), "");
  assert.equal(cleanLabel("this is a whole sentence here"), "");
  assert.equal(cleanLabel("$80"), "");
});

test("element id = screen + label + role; private regions never give text", () => {
  assert.equal(elementId(el("button", { text: "Save" }), "notes").id, "notes|Save|button");
  assert.equal(elementId(el("button", { attrs: { "data-view": "finance" }, text: "Money $120" }), "home").id, "home|view:finance|button");
  assert.equal(elementId(el("button", { attrs: { "aria-label": "Close" } }), "home").id, "home|Close|button");
  assert.equal(elementId(el("div", { text: "my secret message", priv: true, cls: "ct-msg ct-user", attrs: { role: "button" } }), "claude").id, "claude|ct-msg|button");
  assert.equal(elementId(el("input", { priv: true, attrs: { type: "search", name: "q" } }), "notes").id, "notes|q|search");
});

test("taps batch into one hourly append in the day namespace, compact and text-free", async () => {
  const r = rig();
  r.tap(el("button", { text: "Save" })); r.tap(el("input", { priv: true, text: "typed words", attrs: { type: "text" } }));
  r.advance(60000); await r.tr.flush();
  assert.equal(r.sent.length, 1);
  const { ns, op, key, value } = r.sent[0];
  assert.deepEqual([ns, op], [dayNs(new Date(Date.UTC(2026, 11, 7, 15))), "append"]);
  assert.equal(key, hourKey(new Date(Date.UTC(2026, 11, 7, 15))));
  assert.match(ns, /^ux-\d{4}-\d\d-\d\d$/); assert.match(key, /^h\d\d$/);
  assert.deepEqual(events(value).filter((e) => e[0] === "c"), [["c", "home|Save|button"], ["c", "home|input|text"]]);
  assert.ok(!JSON.stringify(value).includes("typed"));
});

test("3 taps on one element within 1s is one rage event that counts up; slower taps are not", async () => {
  const r = rig(), b = el("button", { text: "Go" });
  r.tap(b); r.advance(200); r.tap(b); r.advance(200); r.tap(b); r.advance(200); r.tap(b);
  r.advance(2000); r.tap(b); r.advance(1100); r.tap(b);
  await r.tr.flush();
  const rage = events(r.sent[0].value).filter((e) => e[0] === "r");
  assert.deepEqual(rage, [["r", "home|Go|button", 4]]);
});

test("dead tap when nothing in the page changes within 600ms; not for fields or when the DOM changes", async () => {
  const r = rig();
  r.tap(el("button", { text: "Dead" })); r.advance(700);
  r.tap(el("input", { noDead: true, priv: true, attrs: { type: "text" } })); r.advance(700);
  r.tap(el("div", { interactive: false, text: "plain" })); r.advance(700);
  await r.tr.flush();
  assert.deepEqual(events(r.sent[0].value).filter((e) => e[0] === "d"), [["d", "home|Dead|button"]]);
});

test("navigation records visible time on the previous screen; hiding the page banks time and saves", async () => {
  const r = rig();
  r.advance(5000); r.tr.screen("finance"); r.advance(3000);
  r.doc.visibilityState = "hidden"; r.handlers.visibilitychange();
  r.advance(60000); r.doc.visibilityState = "visible"; r.handlers.visibilitychange();
  r.advance(1000); r.tr.screen("home");
  await r.tr.flush();
  const all = r.sent.flatMap((s) => events(s.value)).filter((e) => e[0] !== "c");
  assert.deepEqual(all, [["n", "home", "finance", 5000], ["s", "finance", 3000], ["n", "finance", "home", 1000]]);
});

test("errors and rejections keep name, hash and file:line only, and repeats count up", async () => {
  const r = rig();
  const err = { name: "TypeError", message: "balance 1234.56 is undefined" };
  r.wh.error({ error: err, filename: "https://x/app.mjs?v=2", lineno: 12, colno: 3 });
  r.wh.error({ error: err, filename: "https://x/app.mjs?v=2", lineno: 12, colno: 3 });
  r.wh.unhandledrejection({ reason: "nope" });
  await r.tr.flush();
  const v = r.sent[0].value, errs = v.e.filter((e) => e[1] === "e");
  assert.equal(errs.length, 2);
  assert.deepEqual([errs[0][2], errs[0][3], v.i[errs[0][5]], errs[0][6]], ["err", "TypeError", "app.mjs:12:3", 2]);
  assert.equal(errs[1][2], "rej");
  assert.ok(!JSON.stringify(v).includes("1234"));
});

test("a full day namespace (413) spills to -2; offline keeps the batch for the next flush", async () => {
  let full = true; const r = rig({ status: (b) => (b.ns.endsWith("-2") ? 200 : full ? 413 : 200) });
  r.tap(el("button", { text: "A" })); await r.tr.flush();
  assert.deepEqual(r.sent.map((s) => s.ns.slice(-2)), [r.sent[0].ns.slice(-2), "-2"]);
  const off = rig({ status: 0 }); off.tap(el("button", { text: "B" })); await off.tr.flush();
  assert.equal(off.tr.pending, 2); // the tap + this page's device row
});

test("100 events flush on their own; a batch stays well under the store's per-entry budget", async () => {
  const r = rig();
  for (let k = 0; k < 100; k++) { r.tap(el("button", { text: "Tab " + "abcdefghij"[k % 10] })); r.advance(1500); }
  await r.tr.flush();
  assert.ok(r.sent.length >= 1);
  assert.ok(JSON.stringify(r.sent[0].value).length < 4000, JSON.stringify(r.sent[0].value).length);
});

test("device row: Pixel model from client hints, kiosk web view, laptop and TV", () => {
  const { deviceInfo } = DEV;
  const phone = { screen: { width: 412, height: 915 }, innerWidth: 412, innerHeight: 800, devicePixelRatio: 2.625, matchMedia: (q) => ({ matches: q === "(pointer:coarse)" }) };
  const chromeUa = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Mobile Safari/537.36";
  assert.deepEqual(deviceInfo({ userAgent: chromeUa, maxTouchPoints: 5, hardwareConcurrency: 8, deviceMemory: 8 }, phone, "Pixel 10"),
    { dev: "pixel-10", kind: "phone", shell: "chrome", cores: 8, mem10: 80, w: 412, h: 915, dpr10: 26 });
  assert.equal(deviceInfo({ userAgent: chromeUa, maxTouchPoints: 5 }, phone).dev, "android"); // reduced UA, no hint: just the OS
  const wv = "Mozilla/5.0 (Linux; Android 16; Pixel 10 Build/BD1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/144.0 Mobile Safari/537.36";
  const k = deviceInfo({ userAgent: wv, maxTouchPoints: 5 }, phone);
  assert.equal(k.dev, "pixel-10"); assert.equal(k.shell, "webview");
  const ip = deviceInfo({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", maxTouchPoints: 5 }, { ...phone, screen: { width: 393, height: 852 } });
  assert.deepEqual([ip.dev, ip.kind, ip.shell, ip.mem10], ["iphone", "phone", "safari", -1]);
  const lap = { screen: { width: 2560, height: 1440 }, innerWidth: 1280, innerHeight: 700, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
  const fx = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
  assert.deepEqual([deviceInfo({ userAgent: fx }, lap).kind, deviceInfo({ userAgent: fx }, lap).shell, deviceInfo({ userAgent: fx }, lap).dev], ["laptop", "firefox", "linux"]);
  assert.equal(deviceInfo({ userAgent: fx }, { ...lap, innerWidth: 2560 }).kind, "tv");
});

test("speed rows: freezes and slow taps add up per batch with visible time; load timings once", async () => {
  let t = Date.UTC(2026, 11, 7, 15), sent = [], obs = {};
  class PO { constructor(f) { this.f = f; } observe({ type }) { obs[type] = this.f; } disconnect() {} static supportedEntryTypes = ["long-animation-frame", "event", "navigation"]; }
  const doc = { visibilityState: "visible", documentElement: {}, addEventListener() {}, removeEventListener() {} };
  const win = { PerformanceObserver: PO, navigator: { userAgent: "Firefox/140.0 X11; Linux", hardwareConcurrency: 4 }, screen: { width: 1920, height: 1080 }, innerWidth: 1200, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }) };
  const tr = createTracker({ doc, win, now: () => t, send: async (b) => { sent.push(b); return 200; }, setTimer: () => 0, clearTimer() {} });
  const feed = (type, list) => obs[type]({ getEntries: () => list });
  feed("long-animation-frame", [{ duration: 30 }, { duration: 120 }, { duration: 900 }]);
  feed("event", [{ name: "pointerup", duration: 480 }, { name: "click", duration: 150 }, { name: "pointermove", duration: 900 }]);
  feed("navigation", [{ responseStart: 80.4, domContentLoadedEventEnd: 900, loadEventEnd: 1500 }]);
  feed("navigation", [{ responseStart: 1, domContentLoadedEventEnd: 1, loadEventEnd: 1 }]);
  t += 60000; await tr.flush();
  const b = sent[0].value, rows = (c) => b.e.filter((e) => e[1] === c).map((e) => e.slice(2));
  assert.deepEqual(rows("p"), [[2, 1020, 900, 1, 480, 60000]]);
  assert.deepEqual(rows("l"), [[80, 900, 1500]]);
  const h = rows("h")[0]; assert.deepEqual([b.i[h[0]], b.i[h[1]], b.i[h[2]], h[3]], ["linux", "laptop", "firefox", 4]);
  t += 500; await tr.flush(); assert.equal(sent.length, 1); // nothing new and under a second visible: no empty row
});
