import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { createKalshiTrader, estimateFee, sportOf } from '../local-host/kalshi/trade.mjs';
import { KalshiTradeClient } from '../local-host/kalshi/writer.mjs';

const NOW = Date.parse('2026-12-16T18:00:00Z');
function setup({ approved = true, held = 0, balance = 50, portfolio = 0, market = {}, rules = {}, book = null, resting = [], reviewer = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kalshi-trade-'));
  fs.mkdirSync(path.join(home, '.local/share/kalshi-bot'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/share/kalshi-bot/rules.json'), JSON.stringify({ approved, mode: 'live', maxOrderUSD: 10, maxDayUSD: 15, maxWeekUSD: 20, maxContracts: 100, feeRate: 0.07, ...rules }));
  const sent = [], canceled = [];
  const writer = {
    event: async () => ({ event: { category: 'Sports' } }),
    markets: async ts => ({ markets: ts.map(t => ({ ticker: t, title: `Leg ${t}`, yes_bid_dollars: '0.7400', yes_ask_dollars: { L1: '0.6000', L2: '0.5000', L3: '0.8000', L4: '0.7500', L5: '0.7500', L6: '0.7500', L7: '0.7500', L8: '0.7500' }[t] ?? '0' })) }),
    market: async ticker => ({ market: { ticker, event_ticker: 'KXEV', status: 'active', market_type: 'binary', yes_ask_dollars: '0.6000', no_ask_dollars: '0.4100', price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0100' }], ...market } }),
    createOrder: async body => { sent.push(body); return { order_id: 'ord-1', fill_count: body.count, remaining_count: '0.00', average_fill_price: body.price, ts_ms: NOW }; },
    cancelOrder: async (id, o) => { canceled.push([id, o]); return { order_id: id, reduced_by: '3.00' }; },
  };
  const strict = p => { const u = new URL(p, 'https://x'); for (const [k, v] of u.searchParams) if (!['subaccount', 'limit', 'cursor'].includes(k) || (k === 'limit' && +v > 100)) throw new Error('reader would refuse ' + p); };
  const reader = { read: async p => (strict(p), 0) || p.startsWith('/portfolio/orders') ? { orders: resting } : ({ market_positions: book ?? (held ? [{ ticker: 'KX-T', position_fp: String(held) }] : []) }) };
  const connection = { tradeAccess: async () => ({ mode: 'live', subaccount: 0, balanceUSD: balance, portfolioValueUSD: portfolio, reader, writer }) };
  return { trader: createKalshiTrader({ connection, home, now: () => NOW, reviewer }), sent, canceled, home };
}
const buy = (t, o = {}) => t.order({ action: 'buy', outcome: 'yes', ticker: 'KX-T', count: 5, price: 0.6, ...o });

test('fresh install writes unapproved default rules and blocks every order', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kalshi-trade-'));
  const conn = { tradeAccess: async () => ({ subaccount: 0, balanceUSD: 100, reader: { read: async () => ({ market_positions: [] }) }, writer: { market: async () => ({ market: { status: 'active' } }), createOrder: async () => assert.fail('must not send') } }) };
  const t = createKalshiTrader({ connection: conn, home, now: () => NOW, sleepMs: 0 });
  const r = await buy(t, { confirm: true });
  assert.equal(r.sent, false); assert.match(r.blocked.join(), /not approved/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.local/share/kalshi-bot/rules.json'), 'utf8')).approved, false);
});

test('preview never sends; --confirm sends the exact guarded body', async () => {
  const { trader, sent } = setup();
  const p = await buy(trader);
  assert.equal(p.preview, true); assert.equal(sent.length, 0);
  const r = await buy(trader, { confirm: true });
  assert.equal(r.sent, true); assert.equal(sent.length, 1);
  assert.deepEqual({ ...sent[0], client_order_id: 'x' }, { ticker: 'KX-T', side: 'bid', count: '5.00', price: '0.6000', time_in_force: 'immediate_or_cancel', self_trade_prevention_type: 'taker_at_cross', client_order_id: 'x', subaccount: 0 });
});

test('buying NO sends a YES-side ask at 1 - price', async () => {
  const { trader, sent } = setup();
  await trader.order({ action: 'buy', outcome: 'no', ticker: 'KX-T', count: 2, price: 0.41, confirm: true });
  assert.equal(sent[0].side, 'ask'); assert.equal(sent[0].price, '0.5900');
});

test('caps: per order, day and week count worst-case cost including fee', async () => {
  const { trader } = setup();
  assert.equal(estimateFee(5, 0.6, 0.07), 0.09);
  assert.match((await buy(trader, { count: 20 })).blocked.join(), /per-order cap/);
  assert.equal((await buy(trader, { count: 15, confirm: true })).sent, true); // 9.00 + fee
  assert.match((await buy(trader, { count: 15 })).blocked.join(), /daily cap/);
});

test('cash below worst-case cost blocks', async () => {
  const { trader } = setup({ balance: 0.01 });
  assert.match((await buy(trader)).blocked.join(), /below the worst-case cost/);
});

test('buying the opposite side of a held position is refused instead of silently closing it', async () => {
  const { trader, sent } = setup({ held: 3 });
  const r = await trader.order({ action: 'buy', outcome: 'no', ticker: 'KX-T', count: 1, price: 0.41, confirm: true });
  assert.equal(r.sent, false); assert.match(r.blocked.join(), /sell first/); assert.equal(sent.length, 0);
});

test('sells are owner-only, reduce-only, immediate-or-cancel and capped by holdings', async () => {
  const { trader, sent } = setup({ held: 3 });
  assert.match((await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 2, price: 0.5, confirm: true })).blocked.join(), /owner-only/);
  assert.match((await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 5, price: 0.5, owner: true, confirm: true })).blocked.join(), /cannot sell 5/);
  assert.match((await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 2, price: 0.5, owner: true, rest: true, confirm: true })).blocked.join(), /immediate-or-cancel/);
  const ok = await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 2, price: 0.5, owner: true, confirm: true });
  assert.equal(ok.sent, true); assert.equal(sent[0].side, 'ask'); assert.equal(sent[0].reduce_only, true); assert.equal(sent[0].time_in_force, 'immediate_or_cancel');
});

test('resting orders need owner; inactive markets and off-grid prices block', async () => {
  assert.match((await buy(setup().trader, { rest: true })).blocked.join(), /owner-only/);
  assert.match((await buy(setup({ market: { status: 'closed' } }).trader)).blocked.join(), /market is closed/);
  assert.match((await buy(setup().trader, { price: 0.605 })).blocked.join(), /price grid/);
});

test('stop switch blocks new orders but cancel still works', async () => {
  const { trader, canceled } = setup();
  trader.stop();
  assert.match((await buy(trader, { confirm: true })).blocked.join(), /stopped/);
  assert.equal((await trader.cancel({ orderId: 'ord-1', ticker: 'KX-T' })).canceledContracts, 3);
  assert.deepEqual(canceled[0], ['ord-1', { ticker: 'KX-T', subaccount: 0 }]);
  trader.resume(); assert.equal((await buy(trader, { confirm: true })).sent, true);
});

test('writer signs timestamp + METHOD + full path for create and cancel, query excluded', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519'), keyId = randomUUID(), calls = [];
  const c = new KalshiTradeClient({ mode: 'demo', keyId, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), now: () => NOW,
    fetchImpl: async (url, req) => { calls.push({ url, ...req }); return Response.json({ order_id: 'o1', reduced_by: '1.00', fill_count: '0', remaining_count: '0', ts_ms: 1 }, { status: req.method === 'POST' ? 201 : 200 }); } });
  await c.createOrder({ ticker: 'KX-T', side: 'bid', count: '1.00', price: '0.5000', time_in_force: 'immediate_or_cancel', self_trade_prevention_type: 'taker_at_cross', client_order_id: 'desk-1', subaccount: 0 });
  await c.cancelOrder('o1', { ticker: 'KX-T' });
  assert.equal(calls[0].url, 'https://external-api.demo.kalshi.co/trade-api/v2/portfolio/events/orders');
  assert.equal(calls[1].url, 'https://external-api.demo.kalshi.co/trade-api/v2/portfolio/events/orders/o1?subaccount=0&market_ticker=KX-T');
  for (const [call, method, p] of [[calls[0], 'POST', '/trade-api/v2/portfolio/events/orders'], [calls[1], 'DELETE', '/trade-api/v2/portfolio/events/orders/o1']]) {
    const h = new Headers(call.headers); assert.equal(call.method, method); assert.equal(call.redirect, 'error');
    assert.ok(verify(null, Buffer.from(h.get('KALSHI-ACCESS-TIMESTAMP') + method + p), publicKey, Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE'), 'base64')));
  }
});

test('writer rejects anything outside the order schema before signing', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const c = new KalshiTradeClient({ mode: 'live', keyId: randomUUID(), privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), fetchImpl: async () => assert.fail('sent') });
  const good = { ticker: 'KX-T', side: 'bid', count: '1.00', price: '0.5000', time_in_force: 'immediate_or_cancel', self_trade_prevention_type: 'taker_at_cross', client_order_id: 'desk-1', subaccount: 0 };
  for (const bad of [{ ...good, side: 'buy' }, { ...good, price: '1.0000' }, { ...good, count: '-1' }, { ...good, transfer: 1 }, { ...good, reduce_only: true, time_in_force: 'good_till_canceled' }, { ...good, ticker: '../withdraw' }])
    await assert.rejects(c.createOrder(bad), /Unsupported/);
  await assert.rejects(c.market('../portfolio/balance'), /Invalid/);
});

test('null caps mean no cap (owner choice); cash check still applies', async () => {
  const { trader } = setup({ balance: 1000, rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxContracts: null } });
  assert.equal((await buy(trader, { count: 900, price: 0.6, confirm: true })).sent, true);
  assert.match((await buy(setup({ balance: 1, rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxContracts: null } }).trader, { count: 900 })).blocked.join(), /below the worst-case cost/);
});

test('rules.agentsAct lets agents sell and rest without --owner', async () => {
  const { trader, sent } = setup({ held: 3, rules: { agentsAct: true } });
  const r = await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 2, price: 0.5, confirm: true });
  assert.equal(r.sent, true); assert.equal(sent[0].reduce_only, true);
  assert.equal(trader.status().autonomy.agentsAct, true);
});

test('set changes one rule, owner-only, validated and logged', () => {
  const { trader, home } = setup();
  assert.throws(() => trader.set({ key: 'agentsAct', value: 'true' }), /owner-only/);
  assert.throws(() => trader.set({ key: 'feeRate', value: '0', owner: true }), /Settable/);
  assert.throws(() => trader.set({ key: 'stopLossPct', value: '150', owner: true }), /under 100/);
  assert.deepEqual(trader.set({ key: 'stopLossPct', value: '30', owner: true }), { key: 'stopLossPct', from: null, to: 30 });
  assert.equal(trader.set({ key: 'stopLossPct', value: 'off', owner: true }).to, null);
  assert.equal(trader.set({ key: 'wakeActs', value: 'true', owner: true }).to, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.local/share/kalshi-bot/rules.json'), 'utf8')).wakeActs, true);
});

test('stake caps by odds tier: longshot, toss-up, favorite; held contracts count', async () => {
  const caps = { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxLongshotUSD: 2, maxTossupUSD: 4, maxFavoriteUSD: 6 };
  const { trader } = setup({ rules: caps, balance: 100 });
  assert.match((await buy(trader, { price: 0.2, count: 11 })).blocked.join(), /longshot cap \$2\.00/);
  assert.equal((await buy(trader, { price: 0.2, count: 9 })).ok, true);
  assert.match((await buy(trader, { price: 0.5, count: 8 })).blocked.join(), /tossup cap \$4\.00/);
  assert.equal((await buy(trader, { price: 0.7, count: 8 })).ok, true); // 5.60 + fee
  const held = setup({ rules: caps, balance: 100, held: 5 }).trader;
  assert.match((await buy(held, { price: 0.7, count: 4 })).blocked.join(), /incl\. 5 held, favorite at 70¢/);
});

test('tier caps as % of account value (cash + positions); the tighter of % and $ wins', async () => {
  const rules = { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxLongshotPct: 2, maxTossupPct: 4, maxFavoritePct: 6 };
  const { trader } = setup({ rules, balance: 60, portfolio: 40 }); // $100 account
  assert.match((await buy(trader, { price: 0.5, count: 8 })).blocked.join(), /tossup cap \$4\.00 \(4% of \$100\.00 account\)/);
  assert.equal((await buy(trader, { price: 0.5, count: 7 })).ok, true);
  assert.equal((await buy(trader, { price: 0.8, count: 7 })).ok, true); // 5.60 + fee under $6
  const both = setup({ rules: { ...rules, maxFavoriteUSD: 3 }, balance: 60, portfolio: 40 }).trader;
  assert.match((await buy(both, { price: 0.8, count: 4 })).blocked.join(), /favorite cap \$3\.00/);
  const grown = setup({ rules, balance: 500, portfolio: 500 }).trader; // $1000 account -> $40 toss-up
  assert.equal((await buy(grown, { price: 0.5, count: 70 })).ok, true);
});

test('how many markets at once, and all bets together as % of account', async () => {
  const pos = (t, n, cost) => ({ ticker: t, position_fp: String(n), market_exposure_dollars: String(cost) });
  const rules = { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxOpenMarkets: 2, maxTotalPct: 20 };
  const two = setup({ rules, balance: 90, portfolio: 10, book: [pos('KX-A', 5, 2), pos('KX-B', 5, 2)] }).trader;
  assert.match((await buy(two, { count: 1 })).blocked.join(), /already in 2 markets; the limit is 2/);
  const addOn = setup({ rules, balance: 90, portfolio: 10, book: [pos('KX-T', 5, 2), pos('KX-B', 5, 2)] }).trader;
  assert.equal((await buy(addOn, { count: 1 })).ok, true, 'adding to a market you are already in is fine');
  const rest = setup({ rules, balance: 90, portfolio: 10, book: [pos('KX-A', 5, 2)], resting: [{ status: 'resting', ticker: 'KX-C', action: 'buy', side: 'yes', remaining_count_fp: '10', yes_price_dollars: '0.5' }] }).trader;
  assert.match((await buy(rest, { count: 1 })).blocked.join(), /already in 2 markets/, 'resting orders count as being in');
  const total = setup({ rules: { ...rules, maxOpenMarkets: null }, balance: 90, portfolio: 10, book: [pos('KX-A', 30, 15)] }).trader;
  assert.match((await buy(total, { count: 9 })).blocked.join(), /all bets together would be \$20\.5\d, over 20% of the \$100\.00 account \(\$20\.00\)/);
  assert.equal((await buy(total, { count: 8 })).ok, true);
});

test('judgment gate: buys need your own prob + a real why, a minimum edge, and an allowed category', async () => {
  const rules = { requireThesis: true, minEdgePct: 5, categories: ['Sports'] };
  const { trader } = setup({ rules });
  assert.match((await buy(trader)).blocked.join(), /needs --prob.*needs --why/s);
  const why = 'Chiefs at home, 9-2 last 11, opponent missing starting QB; line moved our way';
  assert.match((await buy(trader, { prob: 0.62, why })).blocked.join(), /edge 0\.2 pts .* under the 5-pt minimum/);
  const ok = await buy(trader, { prob: 0.7, why });
  assert.equal(ok.ok, true); assert.equal(ok.edgePts, 8.2); assert.equal(ok.category, 'Sports'); assert.match(ok.thesis, /Chiefs/);
  const pol = setup({ rules: { ...rules, categories: ['Politics'] } }).trader;
  assert.match((await buy(pol, { prob: 0.9, why })).blocked.join(), /Sports is not an allowed category \(Politics\)/);
  const sell = setup({ rules, held: 3 }).trader;
  assert.equal((await sell.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 1, price: 0.5, owner: true })).ok, true, 'sells never need a thesis');
  assert.deepEqual(trader.set({ key: 'categories', value: 'Sports, Economics', owner: true }).to, ['Sports', 'Economics']);
});

test('pre-bet review: risky buys need an independent second opinion that also clears the edge; others skip it', async () => {
  const why = 'Underdog at home, starting QB back from injury, won last 3 head-to-head; line overreacting';
  const seen = []; let answer = { ok: true, verdict: 'PASS', prob: 0.2, note: 'injury report says QB is out' };
  const s = setup({ rules: { minEdgePct: 5, preReview: ['longshot'] }, reviewer: async a => { seen.push(a); return answer; } });
  const lb = o => buy(s.trader, { price: 0.25, count: 4, prob: 0.4, why, ...o });
  const p = await lb(); assert.equal(p.ok, true); assert.equal(seen.length, 0, 'preview does not spend a review'); assert.match(p.warnings.join(), /independent Claude reviews/);
  assert.match((await lb({ confirm: true })).blocked.join(), /second opinion says PASS at 20%: injury report/);
  assert.equal(seen[0].tier, 'longshot'); assert.match(seen[0].thesis, /Underdog/);
  answer = { ok: true, verdict: 'BUY', prob: 0.28, note: 'close' };
  assert.match((await lb({ confirm: true })).blocked.join(), /only 1\.\d pts edge/);
  answer = { ok: true, verdict: 'BUY', prob: 0.38, note: 'agree' };
  const ok = await lb({ confirm: true }); assert.equal(ok.sent, true); assert.equal(ok.review.verdict, 'BUY');
  answer = { ok: false, note: 'timeout' }; assert.match((await lb({ confirm: true })).blocked.join(), /review failed \(timeout\)/);
  const n = seen.length; assert.equal((await buy(s.trader, { price: 0.5, count: 2, prob: 0.6, why, confirm: true })).sent, true); assert.equal(seen.length, n, 'toss-ups skip review');
});

test('parlays: valued by their legs — your leg chances multiplied, every leg a good bet, no big premium over the legs', async () => {
  const legs = [{ market_ticker: 'L1', side: 'yes' }, { market_ticker: 'L2', side: 'yes' }, { market_ticker: 'L3', side: 'yes' }]; // legs multiply to 24¢
  const why = 'Three spreads: home favorites with rested starters, each with a clear matchup edge from recent form';
  const rules = { minEdgePct: 5, requireThesis: true, maxParlayPct: 3, maxLongshotPct: 1, preReview: ['parlay'] };
  const mk = (price, extra = {}) => setup({ rules, balance: 100, market: { mve_selected_legs: legs, price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0010' }], ...extra } });
  const b = (t, o) => t.order({ action: 'buy', outcome: 'yes', ticker: 'KX-T', count: 10, why, ...o });
  assert.match((await b(mk().trader, { price: 0.25, prob: 0.4 })).blocked.join(), /needs --legs with your chance for each of its 3 legs/);
  const weak = await b(mk().trader, { price: 0.25, legs: '0.7,0.45,0.9' });
  assert.match(weak.blocked.join(), /leg 2 \(L2\): your 45% is below its own price 50¢/);
  const pricey = await b(mk().trader, { price: 0.3, legs: '0.75,0.6,0.9' });
  assert.match(pricey.blocked.join(), /costs 25% more than its legs multiplied \(24\.0¢\)/);
  const good = await b(mk().trader, { price: 0.24, legs: '0.75,0.6,0.9' }); // own 40.5% vs 24¢
  assert.equal(good.ok, true, good.blocked?.join()); assert.equal(good.parlay.ownProb, 0.405); assert.ok(good.edgePts > 15);
  assert.match(good.warnings.join(), /parlay: on --confirm an independent Claude/);
  assert.match((await b(mk().trader, { price: 0.24, count: 20, legs: '0.75,0.6,0.9' })).blocked.join(), /parlay cap \$3\.00 \(3% of \$100\.00 account\)/, 'parlays use their own cap, not the 1% longshot cap');
  assert.match((await b(mk(0.24, { allowed_leg_misses: 1 }).trader, { price: 0.24, legs: '0.75,0.6,0.9' })).blocked.join(), /allow missed legs/);
});

test('force deploy: allows fair-value underdogs within 4¢ but still blocks clear losers', async () => {
  const why = 'Road underdog with healthy starters; public money on the favorite inflating the line';
  let answer = { ok: true, verdict: 'PASS', prob: 0.48, note: 'coin-flip-ish' };
  const s = setup({ rules: { forceDeploy: true, preReview: ['longshot', 'tossup'], maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null }, reviewer: async () => answer });
  const tb = () => buy(s.trader, { price: 0.48, count: 4, prob: 0.52, why, confirm: true });
  assert.equal((await tb()).sent, true, 'tossup PASS at 48% vs ~50¢ all-in is not a clear loser');
  answer = { ok: true, verdict: 'PASS', prob: 0.35, note: 'starter ruled out' };
  assert.match((await tb()).blocked.join(), /clear loser — its 35%/);
  answer = { ok: true, verdict: 'PASS', prob: 0.25, note: 'near fair value' };
  const lb = () => buy(s.trader, { price: 0.25, count: 4, prob: 0.3, why, confirm: true });
  assert.equal((await lb()).sent, true, 'fair-value underdog within 4¢ of all-in deploys under forceDeploy');
  answer = { ok: true, verdict: 'PASS', prob: 0.2, note: 'benched striker' };
  assert.match((await lb()).blocked.join(), /clear loser — its 20%/, 'clear loser >4¢ below all-in is still blocked');
});

test('part-contract counts like 0.55 are valid (no float rounding false-alarm)', async () => {
  const { trader } = setup({ rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null } });
  assert.equal((await buy(trader, { count: 0.55 })).ok, true);
  assert.equal((await buy(trader, { count: 0.29 })).ok, true);
});

test('never bets both sides of one game', async () => {
  const { trader } = setup({ book: [{ ticker: 'KXEV-MIN', position_fp: '0.9', market_exposure_dollars: '0.6' }], rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null } });
  const r = await trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXEV-UTA', count: 1, price: 0.6 });
  assert.match(r.blocked.join(), /already hold KXEV-MIN in this same game/);
});

test('variety: at most N markets per sport/series', async () => {
  const pos = t => ({ ticker: t, position_fp: '1', market_exposure_dollars: '0.4' });
  const { trader } = setup({ book: [pos('KX-A'), pos('KX-B')], rules: { maxPerSeries: 2, maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null } });
  assert.match((await buy(trader, { count: 1 })).blocked.join(), /already 2 bets in KX; the limit is 2 per sport/);
});

test('sport and game grouping: props count toward their sport, one bet per game', async () => {
  const { sportOf, gameOf } = await import('../local-host/kalshi/trade.mjs');
  assert.equal(sportOf('KXNBAPTS-26DEC13NOPSAC-X'), 'NBA'); assert.equal(sportOf('KXBTC15M-26DEC132100-00'), 'CRYPTO'); assert.equal(sportOf('KXESOCCERGAME-A-B'), 'ESOCCER');
  assert.equal(gameOf('KXNBAREB-26DEC13NOPSAC-Y'), '26DEC13NOPSAC');
  const pos = t => ({ ticker: t, position_fp: '1', market_exposure_dollars: '0.4' });
  const { trader } = setup({ book: [pos('KXNBAPTS-26DEC13NOPSAC-ZW')], rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null } });
  const r = await trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXNBAREB-26DEC13NOPSAC-JV', count: 1, price: 0.6 });
  assert.match(r.blocked.join(), /already betting this game via KXNBAPTS-26DEC13NOPSAC-ZW/);
});

test('exchange shards: a buy on a shard with no cash first moves the owner cash there, then sends', async () => {
  const { trader, sent, home } = setup({ market: { exchange_index: 0 }, rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null } });
  // patch the fake writer through the connection the trader uses
  const moves = []; let bal = new Map([[3, 9.5], [0, 0]]);
  const conn = { tradeAccess: async () => ({ mode: 'live', subaccount: 0, balanceUSD: 9.5, portfolioValueUSD: 0, reader: { read: async p => p.startsWith('/portfolio/orders') ? { orders: [] } : { market_positions: [] } },
    writer: { market: async t => ({ market: { ticker: t, event_ticker: 'KXEV', status: 'active', market_type: 'binary', exchange_index: 0, yes_ask_dollars: '0.6000', price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0100' }] } }),
      shardBalances: async () => new Map(bal), moveBetweenShards: async m => { moves.push(m); bal.set(m.fromShard, bal.get(m.fromShard) - m.usd); bal.set(m.toShard, (bal.get(m.toShard) ?? 0) + m.usd); return { transfer_id: 't1' }; },
      createOrder: async body => { sent.push(body); return { order_id: 'o', fill_count: body.count, remaining_count: '0' }; } } }) };
  const { createKalshiTrader } = await import('../local-host/kalshi/trade.mjs');
  const t = createKalshiTrader({ connection: conn, home, now: () => NOW, sleepMs: 0 });
  const r = await t.order({ action: 'buy', outcome: 'yes', ticker: 'KX-T', count: 5, price: 0.6, confirm: true });
  assert.equal(r.sent, true); assert.equal(moves.length, 1); assert.equal(moves[0].fromShard, 3); assert.equal(moves[0].toShard, 0); assert.ok(moves[0].usd >= 3.09 && moves[0].usd < 3.2, String(moves[0].usd));
});

test('quality bar: price floor, concrete facts in --why, and the reviewer must find real info under force deploy', async () => {
  let answer = { ok: true, verdict: 'PASS', prob: 0.3, info: false, note: 'player not found' };
  const rules = { forceDeploy: true, minPrice: 0.15, requireFacts: true, requireThesis: true, preReview: ['longshot'], maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null };
  const s = setup({ rules, reviewer: async () => answer });
  const b = o => buy(s.trader, { count: 2, confirm: true, ...o });
  assert.match((await b({ price: 0.07, prob: 0.1, why: 'x'.repeat(90) + ' 1 2' })).blocked.join(), /under the 15¢ floor/);
  assert.match((await b({ price: 0.3, prob: 0.32, why: 'Underdog with a nice payout and the stop-loss protects us, spread across sports for variety' })).blocked.join(), /needs concrete researched facts/);
  const why = 'Bucks 7-3 last 10 games, Giannis listed active, trailing by only 4 with 9:12 left in Q3 against a tired road team';
  assert.match((await b({ price: 0.3, prob: 0.32, why })).blocked.join(), /no solid information/);
  answer = { ok: true, verdict: 'PASS', prob: 0.24, info: true, note: 'clear loser' };
  assert.match((await b({ price: 0.3, prob: 0.32, why })).blocked.join(), /clear loser/);
  answer = { ok: true, verdict: 'PASS', prob: 0.31, info: true, note: 'about fair' };
  assert.equal((await b({ price: 0.3, prob: 0.32, why })).sent, true);
});

test('swing-owned positions: stop-losses and agents cannot sell them; the swing trader and the owner can', async () => {
  const { trader, home } = setup({ held: 3 });
  fs.mkdirSync(path.join(home, '.local/state/kalshi-bot'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/state/kalshi-bot/swing-owned.json'), JSON.stringify({ tickers: ['KX-T'] }));
  const sell = by => trader.order({ action: 'sell', outcome: 'yes', ticker: 'KX-T', count: 1, price: 0.5, owner: true, by });
  for (const by of ['auto-stop-loss', 'local-ai', 'claude']) assert.match((await sell(by)).blocked.join(), /swing trader manages/);
  for (const by of ['swing', 'owner']) assert.ok(!((await sell(by)).blocked ?? []).join().includes('swing trader'));
});

test('history check: a buy whose similar past spots lost money is blocked; the owner and thin history are not', async () => {
  const { appendRecords } = await import('../local-host/kalshi/history.mjs');
  const exp = new Date(NOW + 60 * 60_000).toISOString();
  const s = setup({ market: { expected_expiration_time: exp } });
  appendRecords(Array.from({ length: 50 }, (_, i) => ({ tk: `KXNBAGAME-L${i}-A`, result: 'no', exp: 0, p: [[62, 58, 60], [60, 58, 60]] })), s.home);
  const blocked = await s.trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXNBAGAME-NEW-A', count: 5, price: 0.6, by: 'claude' });
  assert.match((blocked.blocked ?? []).join(), /similar past bets lost money/); assert.ok(blocked.history.cents < 0);
  const owner = await s.trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXNBAGAME-NEW-A', count: 5, price: 0.6, by: 'owner' });
  assert.ok(!(owner.blocked ?? []).join().includes('similar past'));
  const other = await s.trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXUFCFIGHT-NEW-A', count: 5, price: 0.6, by: 'claude' });
  assert.ok(!(other.blocked ?? []).join().includes('similar past')); assert.match(other.warnings.join(), /little history/);
});

test('multi-leg parlays: allows up to 7 legs, blocks 8+, exposes parlayLegs in market(), and maps KXMVE to PARLAY', async () => {
  assert.equal(sportOf('KXMVECROSSCATEGORY-S2026ABC-XYZ'), 'PARLAY');
  const legs7 = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'].map(t => ({ market_ticker: t, side: 'yes' }));
  const legs8 = [...legs7, { market_ticker: 'L8', side: 'yes' }];
  const why = 'Seven researched favorites with 80%+ true win rates across 7 independent matchups tonight';
  const rules = { minEdgePct: 5, requireThesis: true, maxParlayPct: 3, parlayMaxLegs: 7, preReview: ['parlay'] };
  const s7 = setup({ rules, balance: 100, market: { mve_selected_legs: legs7, price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0010' }] } });
  const m7 = await s7.trader.market({ ticker: 'KXMVECROSSCATEGORY-S2026-7' });
  assert.equal(m7.parlayLegs.length, 7);
  assert.ok(m7.legsImplied > 0.07 && m7.legsImplied < 0.08);
  const ok7 = await s7.trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXMVECROSSCATEGORY-S2026-7', count: 10, price: 0.08, legs: '0.8,0.8,0.9,0.85,0.85,0.85,0.85', why });
  assert.equal(ok7.ok, true, ok7.blocked?.join());
  const s8 = setup({ rules, balance: 100, market: { mve_selected_legs: legs8, price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0010' }] } });
  const bad8 = await s8.trader.order({ action: 'buy', outcome: 'yes', ticker: 'KXMVECROSSCATEGORY-S2026-8', count: 10, price: 0.06, legs: '0.8,0.8,0.9,0.85,0.85,0.85,0.85,0.85', why });
  assert.match(bad8.blocked.join(), /parlay has 8 legs; max 7/);
  assert.equal(s7.trader.status().caps.parlayMaxLegs, 7);
  s7.trader.set({ key: 'parlayMaxLegs', value: '5', owner: true });
  assert.equal(s7.trader.status().caps.parlayMaxLegs, 5);
});

test('weather markets are tagged WEATHER and blocked unless allowWeather', async () => {
  assert.equal(sportOf('KXTEMPNYCHS-26DEC21-T45'), 'WEATHER'); assert.equal(sportOf('KXHIGHMIA-26DEC21-B70'), 'WEATHER'); assert.equal(sportOf('KXRAINNYC-26DEC'), 'WEATHER'); assert.equal(sportOf('KXNHLGAME-A'), 'NHL');
  const rules = { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null };
  const r = await setup({ rules }).trader.order({ action: 'buy', outcome: 'no', ticker: 'KXTEMPMIAH-26DEC21-T70', count: 1, price: 0.5 });
  assert.match(r.blocked.join(), /weather market; weather betting is off/);
  const ok = await setup({ rules: { ...rules, allowWeather: true } }).trader.order({ action: 'buy', outcome: 'no', ticker: 'KXTEMPMIAH-26DEC21-T70', count: 1, price: 0.5 });
  assert.doesNotMatch((ok.blocked ?? []).join(), /weather/);
});

test('swing bets size against the whole account even when the account is split (Dan: 10% crypto share made 20% → 2%)', async () => {
  const split = { rules: { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, maxTossupPct: 2 } };
  const rules = { maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, swingTradePct: 20, splits: [{ name: 'crypto', pct: 10, ...split }, { name: 'sports', pct: 90, ...split }] };
  const { trader } = setup({ rules, balance: 100, portfolio: 0 });
  assert.equal((await buy(trader, { price: 0.6, count: 30, by: 'swing' })).ok, true, '$18 + fee is under 20% of $100');
  assert.match((await buy(trader, { price: 0.6, count: 30 })).blocked.join(), /cap/, 'a hunter order still uses the crypto share');
});
