import test from "node:test";
import assert from "node:assert/strict";
import { parsePicks, huntMember, memberHuntPrompt, stampList } from "../local-host/kalshi/member-hunt.mjs";
const noLive = async () => ({ json: async () => ({ markets: [] }) }); // rule hunts re-read live quotes; tests stay offline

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
  const res = await huntMember("gabe", { name: "Gabe", allowance, run, plan: {}, list: [{ ticker: "KXNFL-26DEC20-X", title: "t", yes: 0.3, no: 0.7 }], kalshi });
  assert.equal(res.ok, true); assert.ok(billed > 0);
  assert.equal(calls.length, 1); assert.equal(calls[0].ticker, "KXNFL-26DEC20-X"); assert.equal(calls[0].confirm, true);
});

test("the hunt clock says how many minutes are left, and an override drops the entry window", () => {
  const now = Date.parse("2026-12-19T21:47:00Z");
  const line = "[CRYPTO] KXBTC15M-26DEC192205-05 | up | YES 60/62¢ | vol 900 | ends 12-19T22:05Z";
  assert.equal(stampList([line], now)[0], `${line} | closes in 18 min`);
  const prompt = memberHuntPrompt({ name: "Gabe", list: [line], caps: { perBet: 2.5 }, cashUSD: 10, roomUSD: 2.5, plan: { everyMin: 1 }, now, override: true });
  assert.match(prompt, /Clock: 2026-12-19T21:47:00.000Z/);
  assert.match(prompt, /closes in 18 min/);
  assert.match(prompt, /OVERRIDE this one run/);
});

test("hunt plan file: known keys only, null clears", async () => {
  const { mkdtempSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { readPlan, writePlan } = await import("../local-host/kalshi/hunt-plan.mjs");
  const home = mkdtempSync(join(tmpdir(), "plan-"));
  writePlan(home, { everyMin: "15", playbook: "favorites under 70c", junk: 1 });
  assert.equal(readPlan(home).everyMin, 15); assert.equal(readPlan(home).junk, undefined);
  writePlan(home, { everyMin: null }); assert.equal(readPlan(home).everyMin, undefined); assert.equal(readPlan(home).playbook, "favorites under 70c");
});

test("plan window prefilter skips the model when nothing closes in time, and a future stamp can't freeze the schedule", async () => {
  const now = Date.parse("2026-12-19T21:55:00Z"); let ran = 0;
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 20 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 2.5, maxDayUSD: 25 }) } });
  const list = ["[CRYPTO] KXBTC15M-26DEC191700-00 | up | YES 67/68¢ | vol 9 | ends 12-19T22:05Z | trading closes 12-19T22:00Z", "[NBA] KXNBAGAME-X | y | YES 60/61¢ | vol 9 | ends 12-19T22:03Z"];
  const run = async () => { ran++; return { text: "PASS: x", costUSD: 0 }; };
  const res = await huntMember("gabe", { fetchImpl: noLive, kalshi, run, list, now, plan: { onlySports: ["CRYPTO"], minCloseMin: 6, maxCloseMin: 7 } });
  assert.equal(ran, 0); assert.equal(res.quiet, true);
  await huntMember("gabe", { fetchImpl: noLive, kalshi, run, list, now, plan: { onlySports: ["CRYPTO"], minCloseMin: 4, maxCloseMin: 7 } });
  assert.equal(ran, 1);
});

test("rule mode buys the favored side in range without any AI call, once per market", async () => {
  const { rulePicks } = await import("../local-host/kalshi/member-hunt.mjs");
  const list = ["[CRYPTO] KXBTC15M-26DEC191715-15 | up | YES 30/32¢ | vol 9 | ends x", "[CRYPTO] KXETH15M-26DEC191715-15 | up | YES 64/66¢ | vol 9 | ends x", "[CRYPTO] KXSOL15M-26DEC191715-15 | up | YES 49/51¢ | vol 9 | ends x"];
  const p = rulePicks(list, { perBet: 2.5, minPrice: 0.6, maxPrice: 0.99 });
  assert.deepEqual(p.map((x) => [x.ticker, x.side, x.price]), [["KXBTC15M-26DEC191715-15", "no", 0.72], ["KXETH15M-26DEC191715-15", "yes", 0.68]]);
  let ran = 0, orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 20 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 2.5, maxDayUSD: 25 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 3 }; } } });
  const opts = { fetchImpl: noLive, kalshi, run: async () => { ran++; return { text: "" }; }, list: list.slice(1), plan: { mode: "rule", minPrice: 0.6, sleeve: "crypto" } };
  await huntMember("zz", opts); await huntMember("zz", opts);
  assert.equal(ran, 0); assert.equal(orders.length, 1); assert.equal(orders[0].sleeve, "crypto");
});

test("lanes: crypto and sports each run the rule on their own split, sharing one scan", async () => {
  const orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 50 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 2.5, maxDayUSD: 25, splits: [{ name: "crypto", rules: { maxOrderUSD: 2.5 } }, { name: "sports", rules: { maxOrderUSD: 10 } }] }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[CRYPTO] KXXRP15M-26DEC191745-45 | up | YES 70/71¢ | vol 9 | ends x", "[NHL] KXNHLGAME-26DEC19BOSNJ-BOS | Boston | YES 80/81¢ | vol 9 | ends x"];
  const r = await huntMember("yy", { fetchImpl: noLive, kalshi, list, run: async () => ({ text: "" }), plan: { mode: "rule", minPrice: 0.6, lanes: [{ name: "crypto", onlySports: ["CRYPTO"], sleeve: "crypto" }, { name: "sports", excludeSports: ["CRYPTO"], sleeve: "sports" }] } });
  assert.deepEqual(orders.map((o) => [o.ticker, o.sleeve, Number(o.count)]), [["KXXRP15M-26DEC191745-45", "crypto", 3], ["KXNHLGAME-26DEC19BOSNJ-BOS", "sports", 11]]);
  assert.match(r.line, /crypto: BET.*sports: BET/);
});

test("excludeTickers keeps a banned market (e.g. DOGE) out before any pick", async () => {
  const now = Date.parse("2026-12-19T21:55:00Z"); let ran = 0;
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 20 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 2.5 }) } });
  const list = ["[CRYPTO] KXDOGE15M-26DEC191700-00 | up | YES 90/91¢ | vol 9 | ends 12-19T22:00Z"];
  const res = await huntMember("gabe", { fetchImpl: noLive, kalshi, run: async () => { ran++; return { text: "" }; }, list, now, plan: { mode: "rule", minPrice: 0.75, excludeTickers: ["KXDOGE"] } });
  assert.equal(ran, 0); assert.equal(res.quiet, true);
});

test('priceByMin: more time left needs a surer favorite; past the last step is skipped', async () => {
  const { rulePicks, minPriceFor } = await import('../local-host/kalshi/member-hunt.mjs');
  const steps = [{ min: 2, price: 0.7 }, { min: 5, price: 0.8 }, { min: 10, price: 0.88 }];
  assert.equal(minPriceFor(steps, 1, 0.75), 0.7); assert.equal(minPriceFor(steps, 4, 0.75), 0.8); assert.equal(minPriceFor(steps, 12, 0.75), null);
  const line = (t, bid, ask, n) => `[CRYPTO] ${t} | x | YES ${bid}/${ask}¢ | vol 900 | ends 12-20T21:00Z | closes in ${n} min`;
  const picks = rulePicks([line('KXBTC15M-26DEC201600-00', 71, 72, 1), line('KXETH15M-26DEC201600-00', 71, 72, 8), line('KXSOL15M-26DEC201600-00', 89, 90, 8), line('KXXRP15M-26DEC201600-00', 95, 96, 12)], { perBet: 10, minPrice: 0.75, priceByMin: steps });
  assert.deepEqual(picks.map((p) => p.ticker), ['KXBTC15M-26DEC201600-00', 'KXSOL15M-26DEC201600-00']);
});

test("maxPerBetPct: a small-coin lane bets a smaller share of cash at a lower price floor", async () => {
  const orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 100 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 100 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[CRYPTO] KXSOL15M-26DEC191745-45 | up | YES 62/63¢ | vol 9 | ends x", "[CRYPTO] KXBTC15M-26DEC191745-45 | up | YES 62/63¢ | vol 9 | ends x"];
  await huntMember("ss", { fetchImpl: noLive, kalshi, list, run: async () => ({ text: "" }), plan: { mode: "rule", minPrice: 0.75, slipCents: 2, lanes: [{ name: "crypto", onlySports: ["CRYPTO"], excludeTickers: ["KXSOL"] }, { name: "small", onlySports: ["CRYPTO"], excludeTickers: ["KXBTC"], minPrice: 0.6, maxPerBetPct: 25 }] } });
  assert.deepEqual(orders.map((o) => [o.ticker, Number(o.count)]), [["KXSOL15M-26DEC191745-45", 37]]); // $25 / (65¢ + 2¢)
});

import { writePlan as _wp, readPlan as _rp } from "../local-host/kalshi/hunt-plan.mjs";
import { mkdtempSync as _mk } from "node:fs";
import { tmpdir as _td } from "node:os";
import _t from "node:test";
import _a from "node:assert/strict";
_t("excludeTickers given as a JSON array string is parsed, not split into bracketed junk", () => {
  const d = _mk(_td() + "/hp-");
  _wp(d, { excludeTickers: '["KXDOGE","KXGOLD","KXWTI"]' });
  _a.deepEqual(_rp(d).excludeTickers, ["KXDOGE", "KXGOLD", "KXWTI"]);
  _wp(d, { excludeTickers: "kxa, KXB" });
  _a.deepEqual(_rp(d).excludeTickers, ["KXA", "KXB"]);
});

test("floorUSD: bets only use cash above the floor, and stop at it", async () => {
  const orders = []; let cash = 70;
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: cash } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 100 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[CRYPTO] KXSOL15M-26DEC191745-45 | up | YES 40/41¢ | vol 9 | ends x"];
  const plan = { mode: "rule", minPrice: 0.3, maxPrice: 0.5, slipCents: 2, floorUSD: 50 };
  await huntMember("fl", { fetchImpl: noLive, kalshi, list, run: async () => ({ text: "" }), plan });
  assert.equal(orders.length, 1); assert.ok(Number(orders[0].count) * orders[0].price <= 20.01, "spends at most $20 (70 - 50)");
  cash = 50.2; const r = await huntMember("fl2", { fetchImpl: noLive, kalshi, list, run: async () => ({ text: "" }), plan });
  assert.equal(orders.length, 1); assert.match(r.line, /at the \$50 floor/);
});

test("lane maxOpenPct: each style gets its own budget of the account", async () => {
  const orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 100 } }), snapshot: async () => ({ positions: { rows: [{ position_fp: "50", market_exposure_dollars: "45" }] } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 1000 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[CRYPTO] KXSOL15M-26DEC191745-45 | up | YES 40/41¢ | vol 9 | ends x", "[CRYPTO] KXBTC15M-26DEC191745-45 | up | YES 90/91¢ | vol 9 | ends x"];
  const plan = { mode: "rule", slipCents: 0, lanes: [{ name: "fav", minPrice: 0.8, maxPrice: 0.99, maxOpenPct: 60 }, { name: "swing", minPrice: 0.3, maxPrice: 0.5, maxOpenPct: 30 }] };
  await huntMember("bb", { fetchImpl: noLive, kalshi, list, run: async () => ({ text: "" }), plan, now: Date.now() });
  const cost = (t) => orders.filter((o) => o.ticker.startsWith(t)).reduce((a, o) => a + Number(o.count) * o.price, 0);
  assert.ok(cost("KXBTC") <= 87 - 45 + 0.01, "favorites: 60% of $145 minus $45 already open"); assert.ok(cost("KXBTC") > 30);
  assert.ok(cost("KXSOL") > 20 && cost("KXSOL") <= (100 + 45 + cost("KXBTC")) * 0.3 + 0.01, "swing: its own 30% budget, not blocked by favorites");
});

test("dayLossPct: no new bets once the account is down that much today", async () => {
  const fsm = await import("node:fs"), osm = await import("node:os"), stateDir = fsm.mkdtempSync(osm.tmpdir() + "/dl-");
  let cash = 100; const orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: cash } }), snapshot: async () => ({ positions: { rows: [] } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 10 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[CRYPTO] KXSOL15M-26DEC191745-45 | up | YES 90/91¢ | vol 9 | ends x"], plan = { mode: "rule", minPrice: 0.8, dayLossPct: 15 }, now = Date.parse("2026-12-21T15:00:00Z");
  await huntMember("dl", { fetchImpl: noLive, kalshi, list, plan, stateDir, now, run: async () => ({ text: "" }) }); assert.equal(orders.length, 1);
  cash = 84; const r = await huntMember("dl", { fetchImpl: noLive, kalshi, list, plan, stateDir, now, run: async () => ({ text: "" }) });
  assert.equal(orders.length, 1); assert.match(r.line, /daily loss limit/); assert.equal(r.quiet, false);
  const r2 = await huntMember("dl", { fetchImpl: noLive, kalshi, list, plan, stateDir, now, run: async () => ({ text: "" }) }); assert.equal(r2.quiet, true);
  await huntMember("dl", { fetchImpl: noLive, kalshi, list: ["[CRYPTO] KXETH15M-26DEC201745-45 | up | YES 90/91¢ | vol 9 | ends x"], plan, stateDir, now: now + 86_400_000, run: async () => ({ text: "" }) }); assert.equal(orders.length, 2, "new day, new start");
});

test("activeHours: no new bets outside the Central-time window", async () => {
  const orders = [];
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 50 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 5 }), order: async (o) => { orders.push(o); return { ok: true, sent: true, filled: 1 }; } } });
  const list = ["[NHL] KXNHLGAME-26DEC21BOSNJ-BOS | Boston | YES 85/86¢ | vol 9 | ends x"], plan = { mode: "rule", minPrice: 0.8, activeHours: [8, 24] };
  const night = await huntMember("ah", { fetchImpl: noLive, kalshi, list, plan, now: Date.parse("2026-12-21T06:30:00Z"), run: async () => ({ text: "" }) });
  assert.equal(orders.length, 0); assert.match(night.line, /outside betting hours/);
  await huntMember("ah", { fetchImpl: noLive, kalshi, list, plan, now: Date.parse("2026-12-21T16:30:00Z"), run: async () => ({ text: "" }) });
  assert.equal(orders.length, 1);
});

test("priceByMin step max: 89–95¢ only in the last minute", async () => {
  const { rulePicks } = await import("../local-host/kalshi/member-hunt.mjs");
  const steps = [{ min: 1, price: 0.77, max: 0.95 }, { min: 5, price: 0.77 }, { min: 7, price: 0.8 }];
  const L = (mins, a) => `[x] KXBTC15M-26DEC221000-00 | BTC | YES ${a - 1}/${a}¢ | closes in ${mins} min`;
  const buy = (mins, a) => rulePicks([L(mins, a)], { perBet: 5, minPrice: 0.77, maxPrice: 0.88, priceByMin: steps, slip: 0 }).length > 0;
  assert.equal(buy(1, 93), true);
  assert.equal(buy(1, 96), false);
  assert.equal(buy(2, 93), false);
  assert.equal(buy(3, 85), true);
  assert.equal(buy(6, 78), false);
  assert.equal(buy(6, 82), true);
  assert.equal(buy(8, 85), false);
});

test("allIn step: last minute 88–95¢ takes the cash left, split over its picks; a lone pick gets half", async () => {
  const { rulePicks } = await import("../local-host/kalshi/member-hunt.mjs");
  const steps = [{ min: 1, price: 0.88, max: 0.95, allIn: true }, { min: 5, price: 0.77 }];
  const L = (t, mins, a) => `[x] ${t} | X | YES ${a - 1}/${a}¢ | closes in ${mins} min`;
  const o = { perBet: 5, minPrice: 0.77, maxPrice: 0.88, priceByMin: steps, slip: 0, freeUSD: 25 };
  let p = rulePicks([L("KXBTC15M-26DEC221000-00", 3, 80), L("KXETH15M-26DEC221000-00", 1, 92), L("KXSOL15M-26DEC221000-00", 1, 90)], o);
  assert.deepEqual(p.map((x) => [x.ticker.slice(0, 5), x.count]), [["KXBTC", 6], ["KXETH", 10], ["KXSOL", 10]]); // 25 − 4.92 = 20.08 → 10.04 each
  p = rulePicks([L("KXETH15M-26DEC221000-00", 1, 92)], o);
  assert.equal(p[0].count, 13); // half of 25
  assert.equal(rulePicks([L("KXETH15M-26DEC221000-00", 1, 85)], o).length, 0); // under 88 in the last minute
  assert.equal(rulePicks([L("KXETH15M-26DEC221000-00", 0, 93)], o).length, 1);
});

test("after a stop-loss: buy the flip at flipPrice, or the same side back in range; capped", async () => {
  const { reentryPicks, recentStops } = await import("../local-host/kalshi/member-hunt.mjs");
  const { mkdtemp, writeFile } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const L = (a, b = a - 1) => `[CRYPTO] KXBTC15M-26DEC221000-00 | BTC | YES ${b}/${a}¢ | closes in 6 min`;
  const stops = new Map([["KXBTC15M-26DEC221000-00", { side: "yes", buys: 1 }]]);
  const o = { perBet: 5, minPrice: 0.77, maxPrice: 0.88, flipPrice: 0.65, slip: 0 };
  assert.equal(reentryPicks([L(36, 34)], stops, o)[0]?.side, "no");   // NO ask 66¢ → flip
  assert.equal(reentryPicks([L(45, 44)], stops, o).length, 0);        // NO 56¢: not yet
  assert.equal(reentryPicks([L(78)], stops, o)[0]?.side, "yes");      // YES back to 78¢ → buy again
  assert.equal(reentryPicks([L(36, 34)], new Map([["KXBTC15M-26DEC221000-00", { side: "yes", buys: 3 }]]), o).length, 0); // cap
  const dir = await mkdtemp(join(tmpdir(), "stops-")), f = join(dir, "t.jsonl"), t0 = Date.parse("2026-12-22T16:00:00Z");
  const row = (m, x) => JSON.stringify({ at: new Date(t0 + m * 60e3).toISOString(), type: "order", ticker: "KXBTC15M-26DEC221000-00", ...x });
  await writeFile(f, [row(0, { action: "buy", outcome: "yes", by: "member-hunt" }), row(2, { action: "sell", outcome: "yes", by: "auto-stop-loss" })].join("\n") + "\n");
  assert.equal((await recentStops(f, t0 + 3 * 60e3)).get("KXBTC15M-26DEC221000-00")?.side, "yes");
  await writeFile(f, [row(0, { action: "buy", outcome: "yes", by: "member-hunt" }), row(2, { action: "sell", outcome: "yes", by: "auto-stop-loss" }), row(3, { action: "buy", outcome: "no", by: "member-hunt" })].join("\n") + "\n");
  assert.equal((await recentStops(f, t0 + 4 * 60e3)).size, 0); // re-bought and still held: no more
});

test("livePrices rewrites quotes from the live book and drops closed markets", async () => {
  const { livePrices } = await import("../local-host/kalshi/member-hunt.mjs");
  const list = ["[CRYPTO] KXA-1 | A | YES 82/83¢ | closes in 6 min", "[CRYPTO] KXB-1 | B | YES 50/51¢ | closes in 6 min", "[CRYPTO] KXC-1 | C | YES 10/11¢ | closes in 6 min"];
  const fetchImpl = async (u) => ({ json: async () => ({ markets: [{ ticker: "KXA-1", status: "active", yes_bid_dollars: "0.70", yes_ask_dollars: "0.72" }, { ticker: "KXB-1", status: "closed", yes_bid_dollars: "0", yes_ask_dollars: "0" }] }) });
  assert.deepEqual(await livePrices(list, { fetchImpl }), ["[CRYPTO] KXA-1 | A | YES 70/72¢ | closes in 6 min", "[CRYPTO] KXC-1 | C | YES 10/11¢ | closes in 6 min"]);
});

test("openMarkets: a stale shared list is returned at once and refreshed once in the background (no recursion)", async () => {
  const { openMarkets } = await import("../local-host/kalshi/hunt.mjs");
  let calls = 0; const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return { status: 200, json: async () => ({ markets: [{ ticker: "KXA-" + calls }], cursor: "" }) }; };
  try {
    const first = await openMarkets({ ttlMs: 0 });
    assert.ok(first.length >= 1);
    const again = await openMarkets({ ttlMs: 0 });   // stale → returns old list, refreshes in background
    assert.ok(Array.isArray(again));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(calls <= 3, `fetched ${calls} times`);
  } finally { globalThis.fetch = realFetch; }
});

test("splitFree: free cash is split over this check's picks; a lone pick gets half", async () => {
  const { rulePicks } = await import("../local-host/kalshi/member-hunt.mjs");
  const L = (t, a) => `[CRYPTO] ${t} | X | YES ${a - 1}/${a}¢ | closes in 4 min`;
  const o = { perBet: 1.4, minPrice: 0.77, maxPrice: 0.88, slip: 0, freeUSD: 7, splitFree: true };
  assert.deepEqual(rulePicks([L("KXA-1", 86)], o).map((p) => p.count), [3]);            // $3.50 / 0.88
  assert.deepEqual(rulePicks([L("KXA-1", 86), L("KXB-1", 80)], o).map((p) => p.count), [3, 4]); // $3.50 each
});

test("rule mode: a market the second opinion turned down is not re-asked on the next checks", async () => {
  const list = ["[CRYPTO] KXETH15M-26DEC262115-15 | up | YES 64/66¢ | vol 9 | ends x"];
  let orders = 0;
  const kalshi = () => ({ connection: { status: async () => ({ account: { balanceUSD: 20 } }) }, trader: { status: () => ({ approved: true, spent: { todayUSD: 0 } }), rules: () => ({ maxOrderUSD: 2.5, maxDayUSD: 25 }), order: async () => { orders++; return { ok: false, blocked: ["second opinion says PASS at 19%: no edge"] }; } } });
  const opts = { fetchImpl: noLive, kalshi, run: async () => ({ text: "" }), list, plan: { mode: "rule", minPrice: 0.6 } };
  const first = await huntMember("vv", opts); const second = await huntMember("vv", opts);
  assert.match(first.line, /skipped .*second opinion/);
  assert.equal(orders, 1); assert.match(second.line, /PASS/);
});
