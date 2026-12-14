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
  const fetchImpl = async url => ({ json: async () => url.includes('series_ticker=KXBTC15M') ? { markets: Object.keys(prices).map(tk => ({ ticker: tk, yes_ask_dollars: String(prices[tk]), close_time: close() })) }
    : url.includes('series_ticker') ? { markets: [] } : { markets: Object.entries(prices).map(([tk, y]) => mk(tk, y)) } });
  const trader = { rules: () => ({ swing: true, maxTotalPct: 40, swingTradePct: 20 }), deployed: async () => ({ valueUSD: value, inPlayUSD: held.inPlay }),
    order: async o => { orders.push(o); if (o.action === 'buy') held.inPlay += o.count * o.price; return { sent: true, filled: o.count }; } };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {} });
  const run = async (tk, path_) => { for (const p of path_) { prices[tk] = p; await sw.step(); t += 3000; } };
  return { sw, prices, orders, posts, run, home, held, tick: async (ms = 3000) => { await sw.step(); t += ms; } };
}
const DIP = [0.3, 0.31, 0.32, 0.28, 0.25, 0.22, 0.21, 0.2, 0.2, 0.2, 0.2, 0.205, 0.21, 0.22]; // swings down, then turns up

test('buys the dip with real size, then sells as soon as it is up after fees and turns — no fixed % target', async () => {
  const r = rig(); await r.run('KXBTC15M-A', DIP);
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy); assert.equal(buy.outcome, 'yes'); assert.equal(buy.by, 'swing');
  assert.ok(buy.count * buy.price >= 9, `real size: $${(buy.count * buy.price).toFixed(2)} of a $50 account`);
  assert.deepEqual(swingOwned(r.home), new Set(['KXBTC15M-A']));
  await r.run('KXBTC15M-A', [0.24, 0.25, 0.26, 0.255]); // modest rise, then a 1¢ tick down
  const sell = r.orders.find(o => o.action === 'sell'); assert.ok(sell, 'sold on the first turn while up');
  assert.ok(sell.price > buy.price && sell.price - buy.price < 0.06, `sold at ${sell.price} after buying ${buy.price}`);
  assert.match(r.posts.at(-1), /Swing sell \(up, turning\).*after fees/);
  assert.deepEqual(swingOwned(r.home), new Set());
});

test('a loser that keeps bouncing is held while there is time; one that only slides for 3 min is sold', async () => {
  const r = rig(); await r.run('KXBTC15M-A', DIP);
  const buys = () => r.orders.filter(o => o.action === 'buy').length, sells = () => r.orders.filter(o => o.action === 'sell').length;
  assert.equal(buys(), 1);
  await r.run('KXBTC15M-A', [0.18, 0.16, 0.19, 0.17, 0.15, 0.18, 0.16, 0.14, 0.17, 0.15, 0.13, 0.16]); // down, but bouncing 3¢ each time
  assert.equal(sells(), 0, 'no small-loss sell while it still swings up');
  await r.run('KXBTC15M-A', Array.from({ length: 64 }, (_, i) => +(0.15 - i * 0.001).toFixed(4))); // 3+ min of steady sliding, no bounce
  assert.equal(sells(), 1); assert.match(r.posts.at(-1), /no bounce, sliding/);
});

test('ranks the biggest swingers first and holds several at once; skips crumb-size leftovers', async () => {
  const r = rig({ value: 50 });
  const small = [0.30, 0.30, 0.29, 0.28, 0.27, 0.26, 0.25, 0.24, 0.24, 0.24, 0.24, 0.245, 0.25, 0.26]; // 6¢ swing on ~25¢ = 24%: too small
  const big = DIP; // 12¢ swing on ~21¢
  for (let i = 0; i < DIP.length; i++) { r.prices['KXBTC15M-S'] = small[i]; r.prices['KXBTC15M-B'] = big[i]; r.prices['KXBTC15M-C'] = big[i] + 0.01; await r.tick(); }
  const bought = r.orders.filter(o => o.action === 'buy').map(o => o.ticker);
  assert.ok(bought.includes('KXBTC15M-B') && bought.includes('KXBTC15M-C'), 'two big swingers at once: ' + bought);
  assert.ok(!bought.includes('KXBTC15M-S'));
  const r2 = rig({ value: 50, inPlay: 16 }); await r2.run('KXBTC15M-A', DIP); // only $4 room left vs $10 per trade
  assert.equal(r2.orders.filter(o => o.action === 'buy').length, 0, 'no crumb trade');
});

test('swing is off unless the rule is on', async () => {
  const sw = createSwing({ trader: { rules: () => ({ swing: false }) }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')) });
  assert.equal(await sw.step(), 'off');
});
