import test from "node:test";
import assert from "node:assert/strict";
import { parsePicks, huntMember } from "../local-host/kalshi/member-hunt.mjs";

test("parsePicks needs an edge and caps at three", () => {
  const t = ['{"ticker":"KXNBA-26DEC19-A","side":"yes","price":0.40,"prob":0.60,"why":"x"}','{"ticker":"KXNBA-26DEC19-B","side":"no","price":0.50,"prob":0.52,"why":"thin"}','junk'].join("\n");
  const p = parsePicks(t, { perBet: 10 });
  assert.equal(p.length, 1); assert.equal(p[0].ticker, "KXNBA-26DEC19-A"); assert.ok(p[0].count >= 1);
});

test("huntMember places picks through the member's guarded cli and bills the allowance", async () => {
  const calls = []; let billed = 0;
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 20 } }) },
    trader: { status: () => ({ approved: true, stopped: false, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 10, maxDayUSD: 25 }), order: async (o) => { calls.push(o); return { ok: true, placed: true }; } } });
  const allowance = { check: () => ({ ok: true }), add: (_w, c) => { billed += c; }, blocked: () => "blocked" };
  const run = async () => ({ text: '{"ticker":"KXNFL-26DEC20-X","side":"yes","price":0.30,"prob":0.50,"why":"injury news"}', costUSD: 0.02 });
  const res = await huntMember("gabe", { name: "Gabe", allowance, run, list: [{ ticker: "KXNFL-26DEC20-X", title: "t", yes: 0.3, no: 0.7 }], kalshi });
  assert.equal(res.ok, true); assert.ok(billed > 0);
  assert.equal(calls.length, 1); assert.equal(calls[0].ticker, "KXNFL-26DEC20-X"); assert.equal(calls[0].confirm, true);
});
