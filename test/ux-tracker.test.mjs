import test from "node:test";
import assert from "node:assert/strict";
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
const events = (b) => b.e.map(([, c, ...r]) => [c, ...r.map((x, k) => (typeof x === "number" && ["c", "d", "r"].includes(c) && k === 0) || (c === "n" && k < 2) || (c === "s" && k === 0) ? b.i[x] : x)]);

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
  assert.equal(off.tr.pending, 1);
});

test("100 events flush on their own; a batch stays well under the store's per-entry budget", async () => {
  const r = rig();
  for (let k = 0; k < 100; k++) { r.tap(el("button", { text: "Tab " + "abcdefghij"[k % 10] })); r.advance(1500); }
  await r.tr.flush();
  assert.ok(r.sent.length >= 1);
  assert.ok(JSON.stringify(r.sent[0].value).length < 4000, JSON.stringify(r.sent[0].value).length);
});
