import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeWindow, computeNextTuning, runKalshiAudit, msUntilNextQuarter, tuningFile, auditFile } from '../local-host/kalshi/audit.mjs';
import { createSwing } from '../local-host/kalshi/swing.mjs';

test('msUntilNextQuarter aligns to :01, :16, :31, :46 right after each 15m window closes', () => {
  const t1 = Date.parse('2026-12-16T03:00:30Z'); // 30s before :01
  assert.equal(msUntilNextQuarter(t1), 30_000);
  const t2 = Date.parse('2026-12-16T03:01:00Z'); // right on :01 -> next is :16 (15m)
  assert.equal(msUntilNextQuarter(t2), 15 * 60_000);
  const t3 = Date.parse('2026-12-16T03:14:00Z'); // 2m before :16
  assert.equal(msUntilNextQuarter(t3), 120_000);
});

test('analyzeWindow detects zero-fill sell loops, adverse fills, cold coins, and early small-coin stops', () => {
  const base = Date.parse('2026-12-16T03:30:00Z');
  const orders = [
    { at: new Date(base + 10_000).toISOString(), type: 'order', action: 'buy', outcome: 'yes', ticker: 'KXDOGE15M-X', price: 0.28, fillCount: 10, avgYesFillPrice: 0.21 }, // 7c adverse fill
    { at: new Date(base + 20_000).toISOString(), type: 'order', action: 'buy', outcome: 'no', ticker: 'KXSOL15M-X', price: 0.26, fillCount: 10, avgYesFillPrice: 0.85 }, // NO exec = 0.15 -> 11c adverse
    ...Array.from({ length: 5 }, (_, i) => ({ at: new Date(base + 30_000 + i * 2000).toISOString(), type: 'order', action: 'sell', outcome: 'yes', ticker: 'KXDOGE15M-X', price: 0.2, fillCount: 0 })),
  ];
  const history = [
    { at: new Date(base + 40_000).toISOString(), ticker: 'KXDOGE15M-X', coin: 'DOGE', mode: 'fair', minute: 6, entry: 0.21, cents: -14, how: 'sell' },
    { at: new Date(base + 50_000).toISOString(), ticker: 'KXDOGE15M-X', coin: 'DOGE', mode: 'cheap', minute: 5, entry: 0.28, cents: -10, how: 'stop' },
    { at: new Date(base + 60_000).toISOString(), ticker: 'KXSOL15M-X', coin: 'SOL', mode: 'cheap', minute: 6, entry: 0.27, cents: -11, how: 'stop' },
  ];
  const rep = analyzeWindow({ orders, history, windowStartMs: base, windowEndMs: base + 15 * 60_000 });
  assert.equal(rep.adverseBuys, 2);
  assert.equal(rep.sellFailMax, 5);
  assert.equal(rep.smallEarlyStops, 2);
  assert.equal(rep.perCoin.DOGE.losses, 2);
  assert.equal(rep.severe, true);
  assert.match(rep.anomalyReason, /5 consecutive zero-fill sells/);
});

test('computeNextTuning tightens after mistakes and auto-decays cleanly on winning windows', () => {
  const t0 = Date.parse('2026-12-16T03:46:00Z');
  const badRep = {
    trades: 4, wins: 0, losses: 4, netCents: -40,
    fairCents: -22, fairLosses: 2, smallFairCents: -18, smallFairLosses: 2,
    smallEarlyStops: 2, sellFailMax: 4, zeroFillSells: 5, adverseBuys: 1,
    perCoin: { DOGE: { trades: 2, wins: 0, losses: 2, cents: -24 } },
  };
  const { tuning: t1, changes: c1 } = computeNextTuning({}, badRep, t0);
  assert.equal(t1.minEdge, 0.06);
  assert.equal(t1.smallCheapMaxLeft, 5);
  assert.equal(t1.smallEnterMaxLeft, 5);
  assert.equal(t1.sellRetryMs, 5_000);
  assert.equal(t1.urgentSlip, 0.02);
  assert.equal(t1.maxBuyDrift, 0.02);
  assert.ok(t1.skipCoins.DOGE > t0);
  assert.ok(t1.smallFairDisableUntil > t0);
  assert.ok(c1.some(x => /minEdge 5¢→6¢/.test(x)));
  assert.ok(c1.some(x => /skip DOGE/.test(x)));

  // 17 minutes later after a clean winning window: overrides expire and parameters decay back toward defaults
  const tLater = t0 + 17 * 60_000;
  const goodRep = {
    trades: 2, wins: 2, losses: 0, netCents: 20,
    fairCents: 12, fairLosses: 0, smallFairCents: 0, smallFairLosses: 0,
    smallEarlyStops: 0, sellFailMax: 0, zeroFillSells: 0, adverseBuys: 0,
    perCoin: { BTC: { trades: 2, wins: 2, losses: 0, cents: 20 } },
  };
  const { tuning: t2, changes: c2 } = computeNextTuning(t1, goodRep, tLater);
  assert.equal(t2.minEdge, 0.05);
  assert.equal(t2.smallCheapMaxLeft, 6);
  assert.equal(t2.sellRetryMs, 4_000);
  assert.equal(t2.urgentSlip, 0.01);
  assert.equal(t2.maxBuyDrift, 0.03);
  assert.deepEqual(t2.skipCoins, {});
  assert.equal(t2.smallFairDisableUntil, 0);
  assert.ok(c2.some(x => /unskip DOGE/.test(x)));
});

test('end-to-end: runKalshiAudit writes tuning file, posts summary, stays silent when idle, and swing.mjs honors skipCoins live', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-data-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ka-home-'));
  const t0 = Date.parse('2026-12-16T03:46:00Z');
  const posts = [], anomalies = [];

  // Idle run stays quiet
  const idle = await runKalshiAudit({ dataDir, home, now: () => t0, post: async x => posts.push(x) });
  assert.equal(idle.skipped, true);
  assert.equal(posts.length, 0);

  // Seed 2 DOGE losses + 5 zero-fill sells in the last 15m
  fs.mkdirSync(path.join(home, '.local/state/kalshi-bot'), { recursive: true });
  const sellLines = Array.from({ length: 5 }, (_, i) => JSON.stringify({
    at: new Date(t0 - 60_000 + i * 2000).toISOString(), type: 'order', action: 'sell', outcome: 'yes', ticker: 'KXDOGE15M-26DEC152245-45', price: 0.2, fillCount: 0,
  })).join('\n') + '\n';
  fs.writeFileSync(path.join(home, '.local/state/kalshi-bot/trades.jsonl'), sellLines);
  fs.writeFileSync(path.join(dataDir, 'kalshi-swing.json'), JSON.stringify({
    open: {}, cooldown: {}, entered: {}, stats: { trades: 2, pnl: -4.2 },
    history: [
      { at: new Date(t0 - 120_000).toISOString(), ticker: 'KXDOGE15M-26DEC152245-45', coin: 'DOGE', mode: 'fair', minute: 5, entry: 0.26, cents: -14, how: 'sell' },
      { at: new Date(t0 - 90_000).toISOString(), ticker: 'KXDOGE15M-26DEC152245-45', coin: 'DOGE', mode: 'fair', minute: 4, entry: 0.22, cents: -12, how: 'sell' },
    ],
  }));

  const res = await runKalshiAudit({ dataDir, home, now: () => t0, post: async x => posts.push(x), onAnomaly: async r => anomalies.push(r) });
  assert.equal(res.skipped, false);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /15m log audit.*skip DOGE \(15m\)/);
  assert.equal(anomalies.length, 1);
  assert.ok(fs.existsSync(tuningFile(dataDir)));
  assert.ok(fs.existsSync(auditFile(dataDir)));

  // Verify swing.mjs reads kalshi-swing-tuning.json live and skips DOGE for the next 15m window
  const TWin = Date.parse('2026-12-16T03:45:00Z');
  const close = new Date(TWin + 15 * 60_000).toISOString();
  const tNow = TWin + 11 * 60_000; // 4m left, still within DOGE skip TTL
  const orders = [];
  const candles = Array.from({ length: 62 }, (_, i) => [Math.floor((tNow - (62 - i) * 60_000) / 1000), 0, 0, 0, 100 * Math.exp((i % 2 ? 1 : -1) * 0.0005), 0]);
  const fetchImpl = async url => ({ json: async () => {
    if (url.includes('/ticker')) return { price: '100.3' };
    if (url.includes('/candles')) return url.includes(new Date(TWin).toISOString().replace(/\.\d{3}Z$/, 'Z')) && url.includes('end=' + new Date(TWin).toISOString().replace(/\.\d{3}Z$/, 'Z')) ? [[Math.floor((TWin - 60_000) / 1000), 0, 0, 0, 100, 0]] : candles;
    if (url.includes('series_ticker=KXDOGE15M')) return { markets: [{ ticker: 'KXDOGE15M-NEXT-00' }] };
    if (url.includes('series_ticker')) return { markets: [] };
    return { markets: [{ ticker: 'KXDOGE15M-NEXT-00', status: 'active', close_time: close, yes_bid_dollars: '0.2950', yes_ask_dollars: '0.3050', no_bid_dollars: '0.6950', no_ask_dollars: '0.7050' }] };
  } });
  const trader = {
    rules: () => ({ swing: true, swingCheap: true, maxTotalPct: 40, swingTradePct: 20 }),
    deployed: async () => ({ valueUSD: 100, inPlayUSD: 0 }),
    order: async o => { orders.push(o); return { sent: true, filled: o.count }; },
  };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => tNow, sleep: async () => {} });
  await sw.step();
  assert.equal(orders.length, 0, 'DOGE skipped during its 15m cooldown from kalshi-swing-tuning.json');
});
