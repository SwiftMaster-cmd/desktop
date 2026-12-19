import test from "node:test";
import assert from "node:assert/strict";
import { parsePicks, huntMember } from "../local-host/kalshi/member-hunt.mjs";

test("parsePicks applies the plan edge and pick limit (no built-in ones)", () => {
  const t = ['{"ticker":"KXNBA-26DEC19-A","side":"yes","price":0.40,"prob":0.60,"why":"x"}','{"ticker":"KXNBA-26DEC19-B","side":"no","price":0.50,"prob":0.52,"why":"thin"}','junk'].join("\n");
  assert.equal(parsePicks(t, { perBet: 10 }).length, 2);
  const p = parsePicks(t, { perBet: 10, minEdge: 0.05, maxPicks: 3 });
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

test("hunt plan file: known keys only, null clears", async () => {
  const { mkdtempSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { readPlan, writePlan } = await import("../local-host/kalshi/hunt-plan.mjs");
  const home = mkdtempSync(join(tmpdir(), "plan-"));
  writePlan(home, { everyMin: "15", playbook: "favorites under 70c", junk: 1 });
  assert.equal(readPlan(home).everyMin, 15); assert.equal(readPlan(home).junk, undefined);
  writePlan(home, { everyMin: null }); assert.equal(readPlan(home).everyMin, undefined); assert.equal(readPlan(home).playbook, "favorites under 70c");
});
