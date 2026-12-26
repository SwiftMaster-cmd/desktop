import test from "node:test";
import assert from "node:assert/strict";
import { createTracker, reloadFor } from "../public/ux-tracker.mjs";

function page({ why = null, discarded = false } = {}) {
  const mem = new Map(why ? [["ux-reload", why]] : []); let obs = {};
  class PO { constructor(f) { this.f = f; } observe({ type }) { obs[type] = this.f; } disconnect() {} static supportedEntryTypes = ["navigation"]; }
  const win = { PerformanceObserver: PO, sessionStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) }, navigator: { userAgent: "x" }, addEventListener() {}, removeEventListener() {} };
  const doc = { visibilityState: "visible", wasDiscarded: discarded, documentElement: {}, addEventListener() {}, removeEventListener() {} };
  const sent = []; const tr = createTracker({ win, doc, now: () => 1e12, send: async (b) => (sent.push(b), 200), setTimer: () => 0, clearTimer() {} });
  return { tr, sent, mem, nav: (type) => obs.navigation({ getEntries: () => [{ type, responseStart: 10, domContentLoadedEventEnd: 20, loadEventEnd: 30 }] }) };
}
const lrow = async (p) => { await p.tr.flush(); const b = p.sent[0].value, e = b.e.find((x) => x[1] === "o"); return [b.i[e[2]], b.i[e[3]]]; };

test("a reload nothing in the app asked for is marked outside", async () => {
  const p = page(); p.nav("reload"); assert.deepEqual(await lrow(p), ["reload", "outside"]);
});
test("an app reload carries its reason to the next load, once", async () => {
  const mem = new Map(); globalThis.sessionStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  let went = 0; reloadFor("update-idle", () => went++); assert.equal(went, 1); assert.equal(mem.get("ux-reload"), "update-idle");
  const p = page({ why: mem.get("ux-reload") }); p.nav("reload"); assert.deepEqual(await lrow(p), ["reload", "update-idle"]); assert.equal(p.mem.has("ux-reload"), false);
  delete globalThis.sessionStorage;
});
test("a page the browser threw out for memory says discarded", async () => {
  const p = page({ discarded: true }); p.nav("navigate"); assert.deepEqual(await lrow(p), ["discarded", "outside"]);
});
test("a fresh open is navigate with no reason", async () => {
  const p = page(); p.nav("navigate"); assert.deepEqual(await lrow(p), ["navigate", "-"]);
});
