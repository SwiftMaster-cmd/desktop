import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSwing, swingOwned, fairUp, cheapScore } from '../local-host/kalshi/swing.mjs';

const T0 = Date.parse('2026-12-14T05:00:00Z'); // window opened at T0, closes T0+15m
// Fake Kalshi + Coinbase: yes = Kalshi YES mid (1¢ spread); spot = live BTC; BTC opened the window at 100000; σ ≈ 0.1%/min.
function rig({ value = 50, inPlay = 0, rules = { swingMaxAsk: 0.85 }, tk = 'KXBTC15M-X-00', minsIn = 4, result } = {}) {
  let t = T0 + minsIn * 60_000; const st = { yes: 0.5, spot: 100000, status: 'active', result }, orders = [], posts = [], held = { inPlay };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'swh-'));
  const close = new Date(T0 + 15 * 60_000).toISOString(), series = tk.split('-')[0];
  const candles = n => Array.from({ length: n }, (_, i) => [Math.floor((t - (n - i) * 60_000) / 1000), 0, 0, 0, 100000 * Math.exp((i % 2 ? 1 : -1) * 0.0005), 0]);
  const fetchImpl = async url => ({ json: async () => {
    if (url.includes('/ticker')) return { price: String(st.spot) };
    if (url.includes('/candles')) return url.includes(new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) && url.includes('end=' + new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) ? [[Math.floor((T0 - 60_000) / 1000), 0, 0, 0, 100000, 0]] : candles(62);
    if (url.includes('series_ticker=' + series + '&') || url.endsWith('series_ticker=' + series)) return { markets: [{ ticker: tk }] };
    if (url.includes('series_ticker')) return { markets: [] };
    const y = st.yes; return { markets: [{ ticker: tk, status: st.status, result: st.result, close_time: close, yes_bid_dollars: (y - 0.005).toFixed(4), yes_ask_dollars: (y + 0.005).toFixed(4), no_bid_dollars: (1 - y - 0.005).toFixed(4), no_ask_dollars: (1 - y + 0.005).toFixed(4) }] };
  } });
  const trader = { rules: () => ({ swing: true, maxTotalPct: 40, swingTradePct: 20, ...rules }), deployed: async () => ({ valueUSD: value, inPlayUSD: held.inPlay }),
    order: async o => { orders.push(o); if (o.action === 'buy') held.inPlay += o.count * o.price; return { sent: true, filled: o.count }; } };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {} });
  return { sw, st, orders, posts, home, state: () => sw.state(), tick: async (ms = 1000) => { await sw.step(); t += ms; } };
}

test('fair value model: flat coin ≈ 50%, up move → above 50%, more so with less time left', () => {
  assert.ok(Math.abs(fairUp({ spot: 100, open: 100, sigmaPerMin: 0.001, minutesLeft: 10 }) - 0.5) < 1e-9);
  const a = fairUp({ spot: 100.2, open: 100, sigmaPerMin: 0.001, minutesLeft: 10 }), b = fairUp({ spot: 100.2, open: 100, sigmaPerMin: 0.001, minutesLeft: 2 });
  assert.ok(a > 0.65 && b > a, `${a} ${b}`);
});

test('buys the side Kalshi underprices versus the live coin, then sells when the price catches up', async () => {
  const r = rig(); r.st.spot = 100200; r.st.yes = 0.55; // BTC +0.2% with ~11 min left → fair ≈ 73%, Kalshi asks 55.5¢
  await r.tick();
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy, 'bought'); assert.equal(buy.outcome, 'yes'); assert.equal(buy.by, 'swing');
  assert.match(buy.why, /Fair-value BTC: YES asks 56c but the live BTC price puts it at 7\dc/);
  assert.deepEqual(swingOwned(r.home), new Set(['KXBTC15M-X-00']));
  r.st.yes = 0.6; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'not yet at fair');
  r.st.yes = 0.74; await r.tick();
  const sell = r.orders.find(o => o.action === 'sell'); assert.ok(sell); assert.match(r.posts.at(-1), /take: .* beats holding/);
  assert.deepEqual(swingOwned(r.home), new Set());
});

test('no trade when Kalshi already prices it fairly; protector sells when the coin turns against us', async () => {
  const r = rig(); r.st.spot = 100000; r.st.yes = 0.5; await r.tick(); assert.equal(r.orders.length, 0, 'fair price, no edge');
  r.st.spot = 100200; r.st.yes = 0.55; await r.tick(); assert.equal(r.orders.length, 1);
  r.st.spot = 99850; r.st.yes = 0.4; await r.tick(); // BTC now below the open: fair for YES ≈ 33%, >15¢ under entry
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /protector/);
});

test('swing is off unless the rule is on', async () => {
  const sw = createSwing({ trader: { rules: () => ({ swing: false }) }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')) });
  assert.equal(await sw.step(), 'off');
});

test('rides a near-certain winner instead of selling early; cuts a fading loser while its bid is worth something', async () => {
  const r = rig(); r.st.spot = 100200; r.st.yes = 0.55; await r.tick(); assert.equal(r.orders.length, 1);
  r.st.spot = 100600; r.st.yes = 0.85; await r.tick(); // coin far above the open: fair ≈ 97%, an 85¢ bid is worth less than holding
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'holds a likely winner past 80¢');
  const r2 = rig(); r2.st.spot = 100200; r2.st.yes = 0.55; await r2.tick();
  r2.st.spot = 99800; r2.st.yes = 0.3; await r2.tick();
  assert.equal(r2.orders.at(-1).action, 'sell'); assert.match(r2.posts.at(-1), /protector/);
});

test('never buys above 45¢ by default (owner: no 70%ers), even with a big fair-value edge', async () => {
  const r = rig({ rules: {} }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 0);
});

test('cheap side: buys a ~30¢ side where the coin/minute slot has paid, skips slots that lost; 5¢ stop', async () => {
  const r = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5 }); r.st.yes = 0.3; await r.tick(); // SOL, 6 min left: backtest slot positive
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy, 'bought SOL cheap side'); assert.equal(buy.outcome, 'yes'); assert.match(buy.why, /Cheap-side SOL: YES at 31c with 6 min left/);
  assert.ok(buy.count * buy.price <= 50 * 0.04 + 0.01, 'flat 4% size');
  r.st.yes = 0.28; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'small dip held');
  r.st.yes = 0.25; await r.tick(); assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /Cheap-side stop/);
  assert.equal(r.state().history.at(-1).how, 'stop');
  const b = rig({ tk: 'KXBTC15M-X-00', minsIn: 9.5, rules: {} }); b.st.yes = 0.3; await b.tick(); // BTC 6 min: slot lost in history
  assert.equal(b.orders.filter(o => /Cheap-side/.test(o.why ?? '')).length, 0, 'no cheap-side buy in a losing slot');
  assert.ok(cheapScore('BTC', 6).score < 1);
});

test('cheap side holds to the result and records it; our own losses close a slot', async () => {
  const r = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5 }); r.st.yes = 0.3; await r.tick(); assert.equal(r.orders.length, 1);
  r.st.status = 'finalized'; r.st.result = 'yes'; await r.tick();
  const h = r.state().history.at(-1); assert.equal(h.how, 'settled'); assert.ok(h.cents > 60, `won ${h.cents}`); assert.deepEqual(r.state().open, {});
  const losses = Array.from({ length: 30 }, () => ({ mode: 'cheap', coin: 'SOL', minute: 6, cents: -31 }));
  assert.ok(cheapScore('SOL', 6).score > 0); assert.ok(cheapScore('SOL', 6, losses).score < 0, 'own results take over');
});
