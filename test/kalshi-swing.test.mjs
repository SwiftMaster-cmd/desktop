import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSwing, swingOwned } from '../local-host/kalshi/swing.mjs';

// Fake market feed: prices[ticker] = current YES mid; 1¢ spread.
function rig({ value = 50, inPlay = 0, closeMin = 14 } = {}) {
  let t = Date.parse('2026-12-14T05:00:00Z'); const prices = {}, orders = [], posts = [], held = { inPlay };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'swh-'));
  const close = () => new Date(Date.parse('2026-12-14T05:00:00Z') + closeMin * 60_000).toISOString();
  const mk = (tk, y) => ({ ticker: tk, status: 'active', close_time: close(), yes_bid_dollars: (y - 0.005).toFixed(4), yes_ask_dollars: (y + 0.005).toFixed(4), no_bid_dollars: (1 - y - 0.005).toFixed(4), no_ask_dollars: (1 - y + 0.005).toFixed(4) });
  const fetchImpl = async url => ({ json: async () => url.includes('series_ticker=KXETH15M') ? { markets: Object.keys(prices).map(tk => ({ ticker: tk, yes_ask_dollars: String(prices[tk]), close_time: close() })) }
    : url.includes('series_ticker') ? { markets: [] } : { markets: Object.entries(prices).map(([tk, y]) => mk(tk, y)) } });
  const trader = { rules: () => ({ swing: true, maxTotalPct: 40, swingTradePct: 20 }), deployed: async () => ({ valueUSD: value, inPlayUSD: held.inPlay }),
    order: async o => { orders.push(o); if (o.action === 'buy') held.inPlay += o.count * o.price; return { sent: true, filled: o.count }; } };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {} });
  const run = async (tk, path_) => { for (const p of path_) { prices[tk] = p; await sw.step(); t += 3000; } };
  return { sw, prices, orders, posts, run, home, held, tick: async (ms = 3000) => { await sw.step(); t += ms; } };
}
// Uptrend with 3-4¢ zigzags (proven ups), then a pullback from the high that turns up: the side the market is moving toward.
const TREND = [0.13, 0.13, 0.14, 0.13, 0.14, 0.14, 0.18, 0.15, 0.19, 0.16, 0.21, 0.18, 0.24, 0.27, 0.31, 0.29, 0.27, 0.26, 0.26, 0.265, 0.27];
const flip = a => a.map(x => +(1 - x).toFixed(4));
const crash = Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.12 : 0.11));

test('buys the side the market is moving toward, on a pullback, with real size; sells as soon as it is up after fees', async () => {
  const r = rig(); await r.run('KXETH15M-A', TREND);
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy); assert.equal(buy.outcome, 'yes'); assert.equal(buy.by, 'swing');
  assert.ok(buy.count * buy.price >= 9, `real size: $${(buy.count * buy.price).toFixed(2)} of a $50 account`);
  assert.deepEqual(swingOwned(r.home), new Set(['KXETH15M-A']));
  await r.run('KXETH15M-A', [0.30, 0.32, 0.34, 0.33]);
  const sell = r.orders.find(o => o.action === 'sell'); assert.ok(sell, 'sold while up');
  assert.ok(sell.price > buy.price && sell.price - buy.price < 0.08, `sold at ${sell.price} after buying ${buy.price}`);
  assert.match(r.posts.at(-1), /Swing sell \(up, .*after fees/);
  assert.deepEqual(swingOwned(r.home), new Set());
});

test('never buys against the market: the cheap side of a coin that keeps rising is a slide, not a dip', async () => {
  const no = [0.40, 0.40, 0.39, 0.40, 0.39, 0.36, 0.39, 0.35, 0.38, 0.33, 0.36, 0.31, 0.34, 0.29, 0.32, 0.28, 0.27, 0.27, 0.26, 0.26, 0.27];
  const r = rig(); await r.run('KXETH15M-A', flip(no)); // YES climbing 60→73¢, NO sliding to 27¢ with bounces
  assert.equal(r.orders.length, 0);
});

test('follows where the coins go: with most coins rising, a falling coin\'s cheap NO is skipped', async () => {
  const r = rig(), down = flip(TREND);
  for (let i = 0; i < TREND.length; i++) { r.prices['KXETH15M-A'] = TREND[i]; r.prices['KXSOL15M-B'] = TREND[i]; r.prices['KXXRP15M-C'] = down[i]; await r.tick(); }
  const bought = r.orders.filter(o => o.action === 'buy');
  assert.ok(bought.length >= 1 && bought.every(o => o.outcome === 'yes'), 'only YES while the coins rise: ' + bought.map(o => o.ticker + ' ' + o.outcome));
  assert.ok(!bought.some(o => o.ticker === 'KXXRP15M-C'));
});

test('after a loss on one side it does not double down there', async () => {
  const r = rig(); await r.run('KXETH15M-A', TREND);
  await r.run('KXETH15M-A', crash); // sustained crash: protector sells at a loss
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 1);
  await r.run('KXETH15M-A', TREND.map(x => +(x - 0.02).toFixed(4))); // the same YES setup again
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 1, 'no second YES in this market');
});

test('a loser that keeps bouncing is held while there is time; one that only slides is sold', async () => {
  const r = rig(); await r.run('KXETH15M-A', TREND);
  const sells = () => r.orders.filter(o => o.action === 'sell').length;
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 1);
  await r.run('KXETH15M-A', [0.24, 0.22, 0.25, 0.23, 0.21, 0.24, 0.22, 0.20, 0.23, 0.21, 0.20, 0.22]); // down, but bouncing (above the -40% protector)
  assert.equal(sells(), 0, 'no small-loss sell while it still swings up');
  await r.run('KXETH15M-A', Array.from({ length: 64 }, (_, i) => +(0.21 - i * 0.001).toFixed(4))); // 3+ min of steady sliding
  assert.equal(sells(), 1); assert.match(r.posts.at(-1), /no bounce, sliding|protector/);
});

test('ranks the biggest swingers first and holds several at once; skips crumb-size leftovers', async () => {
  const r = rig({ value: 50 });
  const small = TREND.map(x => +(0.27 + (x - 0.27) * 0.5).toFixed(4));
  for (let i = 0; i < TREND.length; i++) { r.prices['KXETH15M-S'] = small[i]; r.prices['KXETH15M-B'] = TREND[i]; r.prices['KXETH15M-C'] = TREND[i] + 0.01; await r.tick(); }
  const bought = r.orders.filter(o => o.action === 'buy').map(o => o.ticker);
  assert.deepEqual(bought.slice(0, 2).sort(), ['KXETH15M-B', 'KXETH15M-C'], 'the two biggest swingers first, at once: ' + bought);
  const r2 = rig({ value: 50, inPlay: 16 }); await r2.run('KXETH15M-A', TREND); // only $4 room left vs $10 per trade
  assert.equal(r2.orders.filter(o => o.action === 'buy').length, 0, 'no crumb trade');
});

test('protector: waits out a flash dip, cuts a sustained drop past -40%', async () => {
  const r = rig(); await r.run('KXETH15M-A', TREND);
  const sells = () => r.orders.filter(o => o.action === 'sell').length;
  await r.run('KXETH15M-A', [0.16, 0.12, 0.11, 0.12, 0.11, 0.11, 0.25]); // flash dip right after buying: no sell
  assert.equal(sells(), 0, 'gave it a chance');
  await r.run('KXETH15M-A', crash);
  assert.match(r.posts.at(-1), /protector/);
});

test('no buys with under 6 minutes left: no time for a swing to come back', async () => {
  const r = rig({ closeMin: 6.5 }); await r.run('KXETH15M-A', TREND);
  assert.equal(r.orders.length, 0);
});

test('swing is off unless the rule is on', async () => {
  const sw = createSwing({ trader: { rules: () => ({ swing: false }) }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')) });
  assert.equal(await sw.step(), 'off');
});

test('needs proven ups: a smooth climb with one pullback is not enough', async () => {
  const smooth = [0.13, 0.13, ...Array.from({ length: 17 }, (_, i) => +(0.14 + i * 0.01).toFixed(2)), 0.29, 0.27, 0.26, 0.26, 0.27];
  const r = rig(); await r.run('KXETH15M-A', smooth);
  assert.equal(r.orders.length, 0);
});

test('Bitcoin: two ups are not enough (needs three), and it trades at half size', async () => {
  const two = [0.13, 0.13, 0.13, 0.14, 0.13, 0.14, 0.14, 0.18, 0.15, 0.19, 0.20, 0.22, 0.24, 0.27, 0.31, 0.29, 0.27, 0.26, 0.26, 0.265, 0.27];
  const r = rig(); for (const p of two) { r.prices['KXETH15M-E'] = p; r.prices['KXBTC15M-B'] = p; await r.tick(); }
  assert.deepEqual(r.orders.filter(o => o.action === 'buy').map(o => o.ticker), ['KXETH15M-E'], 'ETH yes, BTC not on two ups');
  const r2 = rig(); for (const p of TREND) { r2.prices['KXETH15M-E'] = p; r2.prices['KXBTC15M-B'] = p; await r2.tick(); }
  const b = r2.orders.filter(o => o.action === 'buy'), btc = b.find(o => o.ticker.startsWith('KXBTC')), eth = b.find(o => o.ticker.startsWith('KXETH'));
  assert.ok(btc && eth, 'both bought with enough ups');
  assert.ok(Math.abs(btc.count * 2 - eth.count) < 1, `BTC half size: ${btc.count} vs ${eth.count}`);
});

test('25-30¢ entries rank ahead of a cheaper market', async () => {
  const r = rig({ value: 50, inPlay: 10 }); // room for one trade only
  const at18 = TREND.map(x => +(0.17 + (x - 0.27) * 0.8).toFixed(4));
  for (let i = 0; i < TREND.length; i++) { r.prices['KXETH15M-I'] = TREND[i]; r.prices['KXETH15M-L'] = at18[i]; await r.tick(); }
  assert.equal(r.orders.find(o => o.action === 'buy')?.ticker, 'KXETH15M-I');
});
