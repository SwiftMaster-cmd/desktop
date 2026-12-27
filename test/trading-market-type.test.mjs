import test from "node:test";
import assert from "node:assert/strict";
import { marketType, recordsOfType, danRanked, movement } from "../scripts/trading-lab.mjs";
import { pickFor } from "../scripts/trading-check.mjs";

const H = 3600e3, now = 200 * H;
// a BTC 15-min market whose odds move `step`¢ every minute
const mk = (i, exp, step) => ({ tk: `KXBTC15M-26DEC26${String(i).padStart(4, "0")}-00`, result: "yes", exp, p: Array.from({ length: 8 }, (_, k) => [10 - k, 50 + (k % 2 ? step : 0) - 1, 50 + (k % 2 ? step : 0) + 1]) });

test("market type follows how far odds move, over the trailing 6h, and is sticky near a cut", () => {
  assert.equal(movement(mk(0, now, 6)), 6);
  const calm = Array.from({ length: 10 }, (_, i) => mk(i, now - (i + 1) * 0.5 * H, 6));
  const wild = Array.from({ length: 10 }, (_, i) => mk(i, now - (i + 1) * 0.5 * H, 14));
  assert.equal(marketType(calm, now).label, "calm");
  assert.equal(marketType(wild, now).label, "wild");
  assert.equal(marketType(wild, now + 7 * H).label, "unknown"); // older than 6h doesn't count
  const edge = Array.from({ length: 10 }, (_, i) => mk(i, now - (i + 1) * 0.5 * H, 9.7));
  assert.equal(marketType(edge, now).label, "normal");
  assert.equal(marketType(edge, now, "wild").label, "wild"); // within 0.3¢ of the cut → keep the previous type
  const all = [...calm.map((r) => ({ ...r, exp: r.exp - 20 * H })), ...wild];
  const w = recordsOfType(all, "wild"); assert.ok(w.length >= 3); assert.ok(w.every((r) => r.exp > now - 6 * H)); // only markets settled in a wild stretch
});

test("Dan drops a method whose replay loses in the current market type, even before live losses", () => {
  const row = (name, roi) => ({ name, ok: true, plan: { mode: "rule", lanes: [{ name }] }, s: { roi, n: 60 }, score: roi });
  const plan = { mode: "rule", lanes: [{ name: "x", on: true }] };
  const wildRanked = [row("current", -0.012), row("B", 0.08)];
  assert.equal(pickFor({ plan, ranked: danRanked({ ranked: wildRanked, cells: {}, regime: "wild", current: "fav" }), last: { method: "fav", at: now - H }, now }).method, "sit out");
  assert.equal(pickFor({ plan, ranked: danRanked({ ranked: [row("current", 0.027)], cells: {}, regime: "calm", current: "fav" }), last: { method: "fav", at: now - H }, now }), null);
});
