import test from "node:test";
import assert from "node:assert/strict";
import { regimeAt, methodAt, liveBuys, ledger, verdict, danRanked, testerRanked } from "../scripts/trading-lab.mjs";
import { pickFor } from "../scripts/trading-check.mjs";

const row = (name, roi = 0.03, n = 60) => ({ name, ok: true, plan: { mode: "rule", lanes: [{ name }] }, s: { roi, n }, score: roi * Math.sqrt(n) });
const plan = { mode: "rule", lanes: [{ name: "x", on: true }] }, now = 100 * 3600e3;

test("market type: late flips of the leading side over the last 3h", () => {
  const mk = (i, flip) => ({ tk: `KXBTC15M-26DEC26${String(i).padStart(4, "0")}-00`, result: flip ? "no" : "yes", exp: now - 600e3, p: [[7, 88, 90], [3, 95, 97], [1, 97, 99]] });
  assert.equal(regimeAt(Array.from({ length: 20 }, (_, i) => mk(i, false)), now).label, "calm");
  assert.equal(regimeAt(Array.from({ length: 20 }, (_, i) => mk(i, i < 4)), now).label, "choppy");
  assert.equal(regimeAt([mk(1, false)], now).label, "unknown");
});

test("ledger: live hunt buys scored per method × market type", () => {
  const at = (h) => new Date(h * 3600e3).toISOString();
  const trades = [
    { type: "order", by: "member-hunt", action: "buy", at: at(90), ticker: "A", outcome: "yes", price: 0.9, fillCount: 1 },
    { type: "order", by: "member-hunt", action: "buy", at: at(91), ticker: "B", outcome: "yes", price: 0.9, fillCount: 1 },
    { type: "order", by: "auto-take-profit", action: "sell", at: at(91.1), ticker: "B", outcome: "yes", price: 0.97, fillCount: 1 },
  ];
  const lb = liveBuys(trades, [{ ticker: "A", market_result: "no" }]);
  assert.equal(lb.length, 2); assert.ok(lb[0].cents < -90); assert.ok(lb[1].cents > 5 && lb[1].cents < 7);
  const changes = [{ at: 89 * 3600e3, book: "gabe", method: "M1" }];
  assert.equal(methodAt(changes, "gabe", 90 * 3600e3), "M1"); assert.equal(methodAt(changes, "gabe", 88 * 3600e3), null);
  const cells = ledger({ books: [{ id: "gabe", trades, settlements: [{ ticker: "A", market_result: "no" }] }], changes, records: [] });
  assert.equal(cells["M1|unknown"].n, 2);
});

test("Dan only switches to a method proven live in this market type; testers explore the least-tested", () => {
  const ranked = [row("current"), row("A", 0.05), row("B", 0.04), row("C", 0.02)];
  const cells = {
    "A|calm": { n: 30, avg: 2.5 }, "B|calm": { n: 3, avg: 9 }, "C|calm": { n: 12, avg: -1.2 }, "A|choppy": { n: 20, avg: -3 },
  };
  assert.equal(verdict(cells["A|calm"]), "proven"); assert.equal(verdict(cells["C|calm"]), "failed"); assert.equal(verdict(cells["B|calm"]), "testing");
  // calm: A is proven → Dan moves off an unproven current method to A
  assert.equal(pickFor({ plan, ranked: danRanked({ ranked, cells, regime: "calm", current: "Z" }), last: { method: "Z", at: now - 3600e3 }, now }).method, "A");
  // choppy: nothing proven, his current isn't failed → keep it (no change)
  assert.equal(pickFor({ plan, ranked: danRanked({ ranked, cells, regime: "choppy", current: "Z" }), last: { method: "Z", at: now - 3600e3 }, now }), null);
  // choppy and Dan is on A, which failed there → sit out
  assert.equal(pickFor({ plan, ranked: danRanked({ ranked, cells, regime: "choppy", current: "A" }), last: { method: "A", at: now - 3600e3 }, now }).method, "sit out");
  // testers: skip failed C and Dan's A; B (3 live buys) before anything else
  const t = testerRanked({ ranked, cells, regime: "calm", taken: new Set(["A"]) });
  assert.deepEqual(t.map((m) => m.name), ["B"]);
  assert.equal(pickFor({ plan, ranked: t, last: null, now }).method, "B");
});
