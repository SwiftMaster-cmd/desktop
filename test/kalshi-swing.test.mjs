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
const UPS = [0.30, 0.27, 0.31, 0.27, 0.31, 0.28]; // it has bounced up twice already
const DIP = [...UPS, 0.3, 0.31, 0.32, 0.28, 0.25, 0.22, 0.21, 0.2, 0.2, 0.2, 0.2, 0.205, 0.21, 0.22]; // then swings down and turns up

test('buys the dip with real size, then sells as soon as it is up after fees and turns — no fixed % target', async () => {
  const r = rig(); await r.run('KXETH15M-A', DIP);
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy); assert.equal(buy.outcome, 'yes'); assert.equal(buy.by, 'swing');
  assert.ok(buy.count * buy.price >= 9, `real size: $${(buy.count * buy.price).toFixed(2)} of a $50 account`);
  assert.deepEqual(swingOwned(r.home), new Set(['KXETH15M-A']));
  await r.run('KXETH15M-A', [0.24, 0.25, 0.26, 0.255]); // modest rise, then a 1¢ tick down
  const sell = r.orders.find(o => o.action === 'sell'); assert.ok(sell, 'sold on the first turn while up');
  assert.ok(sell.price > buy.price && sell.price - buy.price < 0.06, `sold at ${sell.price} after buying ${buy.price}`);
  assert.match(r.posts.at(-1), /Swing sell \(up, turning\).*after fees/);
  assert.deepEqual(swingOwned(r.home), new Set());
});

test('a loser that keeps bouncing is held while there is time; one that only slides for 3 min is sold', async () => {
  const r = rig(); await r.run('KXETH15M-A', DIP);
  const buys = () => r.orders.filter(o => o.action === 'buy').length, sells = () => r.orders.filter(o => o.action === 'sell').length;
  assert.equal(buys(), 1);
  await r.run('KXETH15M-A', [0.18, 0.16, 0.19, 0.17, 0.15, 0.18, 0.16, 0.14, 0.17, 0.15, 0.14, 0.16]); // down, but bouncing 3¢ each time (above the -40% protector)
  assert.equal(sells(), 0, 'no small-loss sell while it still swings up');
  await r.run('KXETH15M-A', Array.from({ length: 64 }, (_, i) => +(0.15 - i * 0.001).toFixed(4))); // 3+ min of steady sliding, no bounce
  assert.equal(sells(), 1); assert.match(r.posts.at(-1), /no bounce, sliding|protector/);
});

test('ranks the biggest swingers first and holds several at once; skips crumb-size leftovers', async () => {
  const r = rig({ value: 50 });
  const small = [...UPS, 0.30, 0.30, 0.29, 0.28, 0.27, 0.26, 0.25, 0.24, 0.24, 0.24, 0.24, 0.245, 0.25, 0.26]; // smaller swing relative to price
  const big = DIP; // 12¢ swing on ~21¢
  for (let i = 0; i < DIP.length; i++) { r.prices['KXETH15M-S'] = small[i]; r.prices['KXETH15M-B'] = big[i]; r.prices['KXETH15M-C'] = big[i] + 0.01; await r.tick(); }
  const bought = r.orders.filter(o => o.action === 'buy').map(o => o.ticker);
  assert.deepEqual(bought.slice(0, 2).sort(), ['KXETH15M-B', 'KXETH15M-C'], 'the two biggest swingers first, at once: ' + bought);
  const r2 = rig({ value: 50, inPlay: 16 }); await r2.run('KXETH15M-A', DIP); // only $4 room left vs $10 per trade
  assert.equal(r2.orders.filter(o => o.action === 'buy').length, 0, 'no crumb trade');
});

test('protector: past -40% it cuts even if bouncing; at most 2 swings betting the same way', async () => {
  const r = rig(); await r.run('KXETH15M-A', DIP);
  const sells = () => r.orders.filter(o => o.action === 'sell').length;
  await r.run('KXETH15M-A', [0.16, 0.12, 0.11, 0.12, 0.11, 0.11, 0.2]); // flash dip right after buying: no sell (90s grace, needs a sustained drop)
  assert.equal(sells(), 0, 'gave it a chance');
  await r.run('KXETH15M-A', Array.from({ length: 40 }, (_, i) => (i % 2 ? 0.12 : 0.11))); // stays past -40% for 2 min
  assert.match(r.posts.at(-1), /protector/);
});

test('no buys with under 6 minutes left: no time for a swing to come back', async () => {
  const r = rig({ closeMin: 6.5 }); await r.run('KXETH15M-A', DIP);
  assert.equal(r.orders.length, 0);
});

test('swing is off unless the rule is on', async () => {
  const sw = createSwing({ trader: { rules: () => ({ swing: false }) }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')) });
  assert.equal(await sw.step(), 'off');
});

test('needs proven ups: a market that only fell, never bounced, is not bought', async () => {
  const r = rig(); await r.run('KXETH15M-A', [0.40, 0.38, 0.36, 0.34, 0.32, 0.30, 0.28, 0.26, 0.24, 0.22, 0.21, 0.2, 0.2, 0.205, 0.21, 0.22]);
  assert.equal(r.orders.length, 0);
});

test('Bitcoin: two ups are not enough (needs three), and it trades at half size', async () => {
  const two = [0.30, 0.27, 0.31, 0.27, 0.31, 0.29, 0.27, 0.25, 0.23, 0.21, 0.2, 0.2, 0.2, 0.205, 0.21, 0.22]; // exactly two prior ups
  const r = rig(); for (const p of two) { r.prices['KXETH15M-E'] = p; r.prices['KXBTC15M-B'] = p; await r.tick(); }
  assert.deepEqual(r.orders.filter(o => o.action === 'buy').map(o => o.ticker), ['KXETH15M-E'], 'ETH yes, BTC not on two ups');
  const three = [0.30, 0.27, 0.31, 0.27, 0.31, 0.27, 0.31, 0.29, 0.27, 0.25, 0.23, 0.21, 0.2, 0.2, 0.2, 0.205, 0.21, 0.22];
  const r2 = rig(); for (const p of three) { r2.prices['KXETH15M-E'] = p; r2.prices['KXBTC15M-B'] = p; await r2.tick(); }
  const b = r2.orders.filter(o => o.action === 'buy'), btc = b.find(o => o.ticker.startsWith('KXBTC')), eth = b.find(o => o.ticker.startsWith('KXETH'));
  assert.ok(btc && eth, 'both bought with three ups');
  assert.ok(Math.abs(btc.count * 2 - eth.count) < 1, `BTC half size: ${btc.count} vs ${eth.count}`);
});

test('25-30¢ entries rank ahead of a slightly bigger swing elsewhere', async () => {
  const r = rig({ value: 50, inPlay: 10 }); // room for one trade only
  const at27 = [...UPS, 0.33, 0.34, 0.35, 0.32, 0.30, 0.28, 0.27, 0.26, 0.26, 0.26, 0.26, 0.265, 0.27, 0.28];   // ~27¢, 9¢ swing
  const at18 = [0.20, 0.17, 0.21, 0.17, 0.21, 0.18, 0.21, 0.22, 0.22, 0.20, 0.19, 0.18, 0.17, 0.16, 0.16, 0.16, 0.16, 0.165, 0.17, 0.18]; // ~17¢: a bit more swing per ¢ of price
  for (let i = 0; i < at27.length; i++) { r.prices['KXETH15M-I'] = at27[i]; r.prices['KXETH15M-L'] = at18[i]; await r.tick(); }
  assert.equal(r.orders.find(o => o.action === 'buy')?.ticker, 'KXETH15M-I');
});
