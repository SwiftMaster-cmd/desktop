import test from "node:test";
import assert from "node:assert/strict";
import { shouldLite, savedState, startLiteMode, LITE_DAYS, KEY } from "../public/lite-mode.mjs";

test("lite turns on at 10% frozen over 20s+ on screen, not before", () => {
  assert.equal(shouldLite({ frozenMs: 1059, visibleMs: 6506 }), false); // Pixel's first 6.5s: too short to judge
  assert.equal(shouldLite({ frozenMs: 2000, visibleMs: 20000 }), true);
  assert.equal(shouldLite({ frozenMs: 1900, visibleMs: 20000 }), false);
});

test("saved: auto lasts 7 days then re-measures; forced stays", () => {
  const t = Date.UTC(2026, 11, 26);
  assert.equal(savedState(JSON.stringify({ on: true, at: t }), t + (LITE_DAYS - 1) * 864e5).on, true);
  assert.equal(savedState(JSON.stringify({ on: true, at: t }), t + (LITE_DAYS + 1) * 864e5).on, false);
  assert.deepEqual(savedState(JSON.stringify({ on: false, forced: true }), t), { on: false, forced: true });
  assert.equal(savedState("garbage").on, false);
});

function page(url = "https://x/", saved = null) {
  const cls = new Set(), mem = new Map(saved ? [[KEY, saved]] : []); let obs = null;
  class PO { constructor(f) { obs = f; } observe() {} disconnect() {} static supportedEntryTypes = ["long-animation-frame"]; }
  const win = { location: { href: url }, PerformanceObserver: PO, localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) } };
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, documentElement: { classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) }, dataset: {} } };
  return { win, doc, cls, mem, feed: (ms) => obs({ getEntries: () => [{ duration: ms }] }) };
}

test("a freezing page switches itself to lite and remembers it", () => {
  let t = 1e12; const p = page(), seen = [];
  const lm = startLiteMode({ win: p.win, doc: p.doc, now: () => t, onChange: (on, why) => seen.push([on, why]), everyMs: 0 });
  t += 25000; p.feed(40); p.feed(1500); lm.check(); assert.equal(p.cls.has("lite"), false); // 40ms isn't a freeze; 6% isn't enough
  p.feed(1200); lm.check();
  assert.equal(p.cls.has("lite"), true); assert.equal(p.doc.documentElement.dataset.lite, "auto");
  assert.equal(JSON.parse(p.mem.get(KEY)).frozen, 11);
  assert.equal(seen.at(-1)[0], true);
  const again = page("https://x/", p.mem.get(KEY)); startLiteMode({ win: again.win, doc: again.doc, now: () => t + 864e5, everyMs: 0 });
  assert.equal(again.cls.has("lite"), true); // next load on that device starts in lite
});

test("?lite=0 keeps a device full even when it freezes; ?lite=auto clears", () => {
  let t = 1e12; const p = page("https://x/?lite=0");
  const lm = startLiteMode({ win: p.win, doc: p.doc, now: () => t, everyMs: 0 });
  assert.equal(lm.on, false); assert.equal(p.cls.has("lite"), false); assert.equal(JSON.parse(p.mem.get(KEY)).forced, true);
  const q = page("https://x/?lite=auto", p.mem.get(KEY)); startLiteMode({ win: q.win, doc: q.doc, now: () => t, everyMs: 0 }); assert.equal(q.mem.has(KEY), false);
});
