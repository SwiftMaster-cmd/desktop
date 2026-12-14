import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSwing } from '../local-host/kalshi/swing.mjs';

test('swing: buys near the low after it turns up, trails the rise, sells before it gives back; stop cuts losers', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')); let t = Date.parse('2026-12-14T05:00:00Z'), yes = 0.5; const orders = [], posts = [];
  const close = new Date(t + 14 * 60_000).toISOString();
  const fetchImpl = async url => ({ json: async () => url.includes('series_ticker=KXBTC15M') ? { markets: [{ ticker: 'KXBTC15M-X-15', yes_ask_dollars: '0.5000', close_time: close }] } : url.includes('series_ticker') ? { markets: [] }
    : { markets: [{ ticker: 'KXBTC15M-X-15', status: 'active', close_time: close, yes_bid_dollars: (yes - 0.005).toFixed(4), yes_ask_dollars: (yes + 0.005).toFixed(4), no_bid_dollars: (1 - yes - 0.005).toFixed(4), no_ask_dollars: (1 - yes + 0.005).toFixed(4) }] } });
  const trader = { rules: () => ({ swing: true, maxTotalPct: 40 }), deployed: async () => ({ valueUSD: 10, inPlayUSD: 0 }),
    order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const sw = createSwing({ trader, dataDir, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {} });
  const path_ = [0.5, 0.52, 0.55, 0.5, 0.45, 0.42, 0.4, 0.39, 0.38, 0.38, 0.38, 0.38, 0.385, 0.39, 0.4]; // swing down then turns up
  for (const p of path_) { yes = p; await sw.step(); t += 3000; }
  const buy = orders.find(o => o.action === 'buy'); assert.ok(buy, 'bought'); assert.equal(buy.outcome, 'yes'); assert.equal(buy.by, 'swing'); assert.match(buy.why, /near the low of its 3-min range/);
  for (const p of [0.43, 0.46, 0.49, 0.5, 0.48]) { yes = p; await sw.step(); t += 3000; }
  const sell = orders.find(o => o.action === 'sell'); assert.ok(sell, 'sold into the rise'); assert.ok(sell.price > buy.price + 0.03, `sold ${sell.price} vs bought ${buy.price}`);
  assert.match(posts.at(-1), /Swing trail: sold/);
  // stop: fresh run, buy at the low, then it crashes
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')); orders.length = 0; posts.length = 0;
  const sw2 = createSwing({ trader, dataDir: d2, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {} });
  for (const p of path_) { yes = p; await sw2.step(); t += 3000; }
  assert.equal(orders.at(-1).action, 'buy'); yes = 0.28; await sw2.step();
  assert.equal(orders.at(-1).action, 'sell'); assert.match(posts.at(-1), /Swing stop/);
});

test('swing is off unless the rule is on', async () => {
  const sw = createSwing({ trader: { rules: () => ({ swing: false }) }, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')) });
  assert.equal(await sw.step(), 'off');
});
