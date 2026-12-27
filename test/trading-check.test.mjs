import test from "node:test";
import assert from "node:assert/strict";
import { bookStats } from "../scripts/trading-check.mjs";

test("trading check flags an always-vetoed hour and a band that loses held to result", () => {
  const now = Date.parse("2026-12-26T20:00:00Z"), at = new Date(now - 60_000).toISOString();
  const trades = [
    ...Array.from({ length: 12 }, () => ({ type: "order", action: "buy", at, blocked: ["second opinion says PASS at 19%: no edge"] })),
    ...Array.from({ length: 30 }, (_, i) => ({ type: "order", action: "buy", at, ticker: `T${i}`, outcome: "yes", price: 0.85, fillCount: 1, by: "member-hunt" })),
  ];
  const history = { settlements: { rows: Array.from({ length: 30 }, (_, i) => ({ ticker: `T${i}`, market_result: i < 24 ? "yes" : "no" })) } };
  const s = bookStats({ trades, history, balanceUSD: 20, now });
  assert.equal(s.bands["77–88¢ hunt"].n, 30); assert.equal(s.bands["77–88¢ hunt"].avg, -5);
  assert.ok(s.flags.some((f) => /77–88¢ hunt bets lose 5¢/.test(f)));
});

test("method replay: buys the first minute a side is in range, holds to result, fee included", async () => {
  const { replayLane, scorePlan } = await import("../scripts/trading-methods.mjs");
  const r = { tk: "KXBTC15M-26DEC261800-00", result: "yes", exp: 0, p: [[9, 40, 42], [5, 78, 80], [4, 84, 86], [1, 95, 97]] };
  const t = replayLane({ onlySports: ["CRYPTO"], minPrice: 0.77, maxPrice: 0.88, minCloseMin: 1, maxCloseMin: 6 }, r);
  assert.equal(t.side, "yes"); assert.equal(t.price, 0.81); assert.ok(Math.abs(t.pnl - (19 - 100 * 0.07 * 0.81 * 0.19)) < 1e-9);
  assert.equal(replayLane({ onlySports: ["CRYPTO"], excludeTickers: ["KXBTC"], minPrice: 0.77, maxPrice: 0.88 }, r), null);
  const s = scorePlan({ mode: "rule", lanes: [{ name: "c", onlySports: ["CRYPTO"], minPrice: 0.77, maxPrice: 0.88 }, { name: "off", on: false, minPrice: 0.1 }] }, [r], { mid: 1 });
  assert.equal(s.n, 1);
});

test("method picker: switches to a method that qualifies, sits out when none does, keeps a working pick 12h", async () => {
  const { pickFor } = await import("../scripts/trading-check.mjs");
  const plan = { mode: "rule", floorUSD: 5, lanes: [{ name: "crypto", minPrice: 0.77, on: true }] }, now = 100 * 3600e3;
  const row = (name, ok, roi = 0.05) => ({ name, ok, plan: { mode: "rule", lanes: [{ name }] }, s: { roi, n: 60 } });
  const sw = pickFor({ plan, ranked: [row("auto A", true), row("current", false, -0.1)], last: null, now });
  assert.equal(sw.method, "auto A"); assert.equal(sw.plan.floorUSD, 5);
  const out = pickFor({ plan, ranked: [row("current", false, -0.1)], last: null, now });
  assert.equal(out.method, "sit out"); assert.ok(out.plan.lanes.every((l) => l.on === false));
  assert.equal(pickFor({ plan, ranked: [row("auto B", true, 0.09), row("auto A", true)], last: { method: "auto A", at: now - 3600e3 }, now }), null);
  assert.equal(pickFor({ plan, ranked: [row("auto B", true, 0.09), row("auto A", false)], last: { method: "auto A", at: now - 3600e3 }, now }).method, "auto B");
});
