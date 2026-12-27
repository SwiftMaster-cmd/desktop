// Kalshi research methods (owner, Dec 27: "build all 5 stages"): hold-to-result, fair-value edge, maker entries, Kelly sizing,
// drawdown breaker, calibration (Brier + closing-line value).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { replayLane, scorePlan } from "../scripts/trading-methods.mjs";
import { fairUpAt } from "../scripts/kalshi-backtest/spot-cache.mjs";
import { calibration } from "../scripts/trading-check.mjs";
import { drawdown, fairPicks } from "../local-host/kalshi/member-hunt.mjs";

// KXBTC15M-26DEC271215-15 closes Dec 27 12:15 ET = 17:15Z; records count minutes to exp (here exp = close, gap 0 → use exp = close).
const CLOSE = Date.UTC(2026, 11, 27, 17, 15), TK = "KXBTC15M-26DEC271215-15";
const rec = (p, result = "yes") => ({ tk: TK, result, exp: CLOSE, p });
// spot map keyed by candle start (sec): flat 100 with tiny noise for an hour, then rising after the open (open candle = 17:00Z)
function spot({ after = 101 } = {}) {
  const m = new Map(); for (let t = CLOSE / 1000 - 90 * 60; t <= CLOSE / 1000; t += 60) m.set(t, t < CLOSE / 1000 - 17 * 60 ? 100 * (1 + ((t / 60) % 2 ? 0.0004 : -0.0004)) : t < CLOSE / 1000 - 15 * 60 ? 100 : after); // noise only well before the open
  return m;
}

test("fairUpAt uses only closed candles: a jump in the candle that is still open is not seen", () => {
  const s = spot({ after: 100 }), at = CLOSE - 8 * 60e3;
  const base = fairUpAt(s, CLOSE - 15 * 60e3, at, CLOSE);
  s.set(Math.floor(at / 60e3) * 60, 200); // the candle starting at `at` closes 60s later → must be ignored
  assert.equal(fairUpAt(s, CLOSE - 15 * 60e3, at, CLOSE), base);
  assert.ok(fairUpAt(spot({ after: 101 }), CLOSE - 15 * 60e3, at, CLOSE) > 0.9, "1% above the open with tiny vol → near-certain up");
});

test("hold lane ignores the stop; a stop lane sells the dip", () => {
  const r = rec([[8, 55, 57], [7, 20, 22], [6, 20, 22], [1, 90, 92]], "yes");
  const lane = { onlySports: ["CRYPTO"], minPrice: 0.5, maxPrice: 0.6 };
  assert.equal(replayLane(lane, r, { stopPct: 35 }).stopped, true);
  const held = replayLane({ ...lane, hold: true }, r, { stopPct: 35 });
  assert.equal(held.stopped, false); assert.ok(held.pnl > 40);
});

test("fairEdge buys only when fair value beats price + fee; kelly weights the stake", () => {
  const r = rec([[8, 55, 57], [1, 95, 97]], "yes"), sp = { BTC: spot({ after: 101 }) };
  const t = replayLane({ onlySports: ["CRYPTO"], minPrice: 0.15, maxPrice: 0.85, fairEdge: 3 }, r, { spot: sp });
  assert.equal(t.side, "yes"); assert.ok(t.pnl > 0);
  assert.equal(replayLane({ onlySports: ["CRYPTO"], minPrice: 0.15, maxPrice: 0.85, fairEdge: 3 }, rec([[8, 49, 51], [1, 50, 52]]), { spot: { BTC: spot({ after: 100 }) } }), null, "no edge when spot sits at the open");
  const k = replayLane({ onlySports: ["CRYPTO"], minPrice: 0.15, maxPrice: 0.85, fairEdge: 3, kelly: 0.25 }, r, { spot: sp });
  assert.ok(k.w > 0 && k.w <= 0.25);
  const s = scorePlan({ lanes: [{ onlySports: ["CRYPTO"], minPrice: 0.15, maxPrice: 0.85, fairEdge: 3, kelly: 0.25 }] }, [r], { spot: sp, mid: 0 });
  assert.equal(s.n, 1); assert.ok(s.roi > 0);
});

test("maker lane fills only if the ask comes down to the resting price within 3 minutes", () => {
  const lane = { onlySports: ["CRYPTO"], minPrice: 0.5, maxPrice: 0.6, maker: true, hold: true };
  assert.equal(replayLane(lane, rec([[8, 50, 55], [7, 50, 55], [6, 50, 55], [4, 50, 55]])), null, "nobody sold to us");
  const t = replayLane(lane, rec([[8, 50, 55], [7, 48, 51], [1, 95, 97]]));
  assert.equal(t.price, 0.51); assert.ok(t.pnl > 45);
});

test("drawdown breaker reads the book's peak over the window", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dd-")), f = path.join(dir, "b.jsonl"), now = Date.parse("2026-12-27T20:00:00Z");
  fs.writeFileSync(f, [{ at: now - 100 * 3600e3, book: "dan", usd: 500 }, { at: now - 10 * 3600e3, book: "dan", usd: 100 }, { at: now - 3600e3, book: "gabe", usd: 1 }, { at: now - 3600e3, book: "dan", usd: 70 }].map((x) => JSON.stringify(x)).join("\n"));
  assert.equal(drawdown("dan", {}, now, f), null, "off unless the plan sets it");
  const d = drawdown("dan", { ddStopPct: 25, ddHalvePct: 15 }, now, f);
  assert.equal(d.peak, 100, "the 500 is outside the 72h window"); assert.equal(Math.round(d.pct), 30);
});

test("calibration: Brier vs the market's own prices and closing-line value", () => {
  const now = Date.parse("2026-12-27T20:00:00Z"), at = new Date(now - 3600e3).toISOString();
  const trades = [{ type: "order", action: "buy", at, ticker: "A", outcome: "yes", price: 0.6, prob: 0.8, fillCount: 1 }, { type: "order", action: "buy", at, ticker: "B", outcome: "no", price: 0.7, fillCount: 2 }];
  const c = calibration(trades, new Map([["A", "yes"], ["B", "yes"]]), new Map([["A", 0.9], ["B", 0.9]]), now);
  assert.equal(c.n, 2); assert.equal(c.brier, Math.round(1000 * ((0.8 - 1) ** 2 + 0.7 ** 2) / 2) / 1000); assert.equal(c.market, Math.round(1000 * ((0.6 - 1) ** 2 + 0.7 ** 2) / 2) / 1000);
  assert.equal(c.clv, Math.round(10 * ((90 - 60) + (10 - 70)) / 2) / 10);
});

test("live fairPicks: picks the side whose fair value clears ask + fee, sized by Kelly", async () => {
  const now = CLOSE - 8 * 60e3, sp = spot({ after: 101 });
  const candles = [...sp].filter(([t]) => t * 1000 <= now).reverse().map(([t, c]) => [t, c, c, c, c, 1]);
  const fetchImpl = async (u) => /kalshi/.test(u) ? Response.json({ markets: [{ ticker: TK, close_time: new Date(CLOSE).toISOString(), yes_bid_dollars: "0.5500", yes_ask_dollars: "0.5700" }] }) : Response.json(candles);
  const picks = await fairPicks([`[CRYPTO] ${TK} BTC up?`], { fairEdge: 3, kelly: 0.25, perBet: 100, cashUSD: 40, fetchImpl, now });
  assert.equal(picks.length, 1); assert.equal(picks[0].side, "yes"); assert.equal(picks[0].price, 0.58); assert.ok(picks[0].prob > 0.9);
  assert.ok(picks[0].count * (picks[0].price + 0.02) <= 40 * 0.25 + 0.6, "stake follows quarter-Kelly of cash");
});

import { buildTable, decide, estimate, keysFor } from "../scripts/kalshi-backtest/state.mjs";
test("market-state method: learns which side paid in a state, shrinks thin evidence, skips without enough samples", () => {
  // 80 markets where YES at ~55¢ with 7 min left always won → the table says buy YES there; NO there always lost
  const recs = Array.from({ length: 80 }, (_, i) => ({ tk: `KXETH15M-26DEC${String(10 + (i % 15)).padStart(2, "0")}1200-00`, result: "yes", exp: Date.UTC(2026, 11, 10 + (i % 15), 17, 0) + i * 1000, p: [[7, 54, 55]] }));
  const T = buildTable(recs, { regimeOf: () => "calm" });
  const yes = estimate(T, keysFor({ side: "yes", ask: 0.55, minutesLeft: 7, fu: null, regime: "calm" }));
  assert.ok(yes.cents > 20 && yes.cents < 43, "positive but shrunk below the raw +43¢");
  const pick = decide(T, { yesAsk: 0.55, noAsk: 0.46, minutesLeft: 7, fu: null, regime: "calm" });
  assert.equal(pick.side, "yes");
  assert.equal(decide(T, { yesAsk: 0.55, noAsk: 0.46, minutesLeft: 7, fu: null, regime: "calm" }, { minN: 500 }), null, "not enough evidence");
});
