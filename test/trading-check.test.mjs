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
