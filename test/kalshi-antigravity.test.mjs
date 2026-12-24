import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSmart, antigravityWatch, reviewBetSmart, reviewSwing } from '../local-host/kalshi/antigravity-watch.mjs';
import { createKalshiLive } from '../local-host/kalshi/live.mjs';
import { createSwing } from '../local-host/kalshi/swing.mjs';
import { createKalshiTrader } from '../local-host/kalshi/trade.mjs';

test('runSmart prefers Antigravity and falls back to Claude when Antigravity fails', async () => {
  const calls = [];
  const ok = await runSmart({
    prompt: 'check',
    role: 'watch',
    agyRun: async (a) => { calls.push(['agy', a.model]); return { code: 0, out: 'HELD: fine', err: '' }; },
    claudeRun: async () => { calls.push(['claude']); return { code: 0, out: 'HELD: fallback', err: '' }; },
  });
  assert.equal(ok.provider, 'antigravity');
  assert.equal(calls.length, 1);

  const fb = await runSmart({
    prompt: 'check',
    role: 'review',
    agyRun: async () => ({ code: 1, out: '', err: 'quota' }),
    claudeRun: async () => ({ code: 0, out: 'VERDICT: BUY prob=0.6 INFO=yes — good', err: '' }),
  });
  assert.equal(fb.provider, 'claude');
  assert.match(fb.out, /VERDICT: BUY/);
});

test('antigravityWatch posts stop-loss reviews even on HELD and uses --by=antigravity', async () => {
  const posts = [], prompts = [];
  const res = await antigravityWatch(
    { digest: 'cash $99', events: [], reason: 'STOP-LOSS REVIEW for KXSILVER15M' },
    {
      run: async ({ prompt }) => { prompts.push(prompt); return { code: 0, out: 'HELD: silver spot back above strike with 2m left', err: '' }; },
      post: async (t) => posts.push(t),
    },
  );
  assert.equal(res.ok, true);
  assert.match(prompts[0], /--by=antigravity/);
  assert.match(prompts[0], /\.local\/bin\/kalshi rules/);
  assert.match(posts[0], /Antigravity on watch — HELD: silver spot/);
});

test('reviewBetSmart and reviewSwing parse verdicts cleanly', async () => {
  const bet = await reviewBetSmart(
    { market: { ticker: 'KX-A', title: 'Test' }, outcome: 'yes', price: 0.3, prob: 0.45, thesis: 'Strong stats', tier: 'longshot' },
    { run: async () => ({ code: 0, out: 'VERDICT: BUY prob=0.42 INFO=yes — solid live edge', err: '' }) },
  );
  assert.equal(bet.ok, true);
  assert.equal(bet.verdict, 'BUY');
  assert.equal(bet.prob, 0.42);
  assert.equal(bet.info, true);

  const posts = [];
  const sw = await reviewSwing(
    { open: {}, recent: [{ coin: 'ETH', mode: 'fair', entry: 0.28, cents: -5.7, how: 'sell' }], stats: { trades: 8, pnl: -17.5 }, reason: '2 consecutive losses' },
    { run: async () => ({ code: 0, out: 'VERDICT: PAUSE mins=35 — choppy whipsaw regime', err: '' }), post: async (t) => posts.push(t) },
  );
  assert.equal(sw.ok, true);
  assert.equal(sw.action, 'pause');
  assert.equal(sw.mins, 35);
  assert.match(posts[0], /Antigravity swing check — PAUSE 35m/);
});

test('live stopReview covering favorites sends Antigravity review instead of blind auto-selling', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-agy-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'klh-agy-'));
  let t = Date.parse('2026-12-15T17:26:00Z');
  const st = {
    positions: [{ ticker: 'KXSILVER15M-X', position_fp: '72.19', market_exposure_dollars: '48.8000' }], // ~67.6¢ favorite
    market: { status: 'active', yes_bid_dollars: '0.6000', yes_ask_dollars: '0.6200', no_bid_dollars: '0.3800', no_ask_dollars: '0.4000', close_time: '2026-12-15T17:30:00Z' },
  };
  const reader = { read: async (p) => p.startsWith('/portfolio/positions') ? { market_positions: st.positions } : p.startsWith('/portfolio/balance') ? { balance_dollars: '50' } : { orders: [], fills: [] } };
  const writer = { markets: async (ts) => ({ markets: ts.map((tk) => ({ ticker: tk, ...st.market })) }) };
  const orders = [], pushes = [], watches = [];
  const trader = { rules: () => ({ approved: true, stopLossPct: 35, takeProfitPct: 60, stopReview: ['longshot', 'tossup', 'favorite'] }), order: async (o) => { orders.push(o); return { sent: true, filled: o.count }; } };
  const live = createKalshiLive({
    connection: { tradeAccess: async () => ({ subaccount: 0, balanceUSD: 50, reader, writer }) },
    trader, dataDir, home, now: () => t, watcherName: 'Antigravity',
    push: async (x) => pushes.push(x),
    watch: async (p) => { watches.push(p); },
    setTimer: () => 0,
  });
  await live.tick(); watches.length = 0;
  st.market = { ...st.market, yes_bid_dollars: '0.3700', yes_ask_dollars: '0.3900' };
  t += 61_000;
  await live.tick();
  assert.equal(orders.length, 0, 'favorite stop-loss must NOT blind-sell when covered by stopReview');
  assert.match(pushes.at(-1), /Stop hit on KXSILVER15M-X \(favorite\).*Antigravity reviewing/);
  assert.equal(watches.length, 1);
  assert.match(watches[0].reason, /STOP-LOSS REVIEW for KXSILVER15M-X \(favorite\).*closes in 3m.*--by=antigravity/);
});

test('swing fixes: no instant 2-sec self-dump on entry fair value, records actual fill price, and pauses after loss streak via supervisor', async () => {
  const T0 = Date.parse('2026-12-15T18:30:00Z');
  let t = T0 + 4 * 60_000;
  // BTC slightly below open so YES fair ≈ 34% while Kalshi asks 27¢ (bid 25¢) -> buys YES at 27¢, actual fill 25¢.
  const st = { yesBid: 0.25, yesAsk: 0.27, spot: 99850, status: 'active', result: null };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-fix-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'swh-fix-'));
  const close = new Date(T0 + 15 * 60_000).toISOString();
  const candles = (n) => Array.from({ length: n }, (_, i) => [Math.floor((t - (n - i) * 60_000) / 1000), 0, 0, 0, 100000 * Math.exp((i % 2 ? 1 : -1) * 0.0008), 0]);
  const fetchImpl = async (url) => ({ json: async () => {
    if (url.includes('/ticker')) return { price: String(st.spot) };
    if (url.includes('/candles')) return url.includes(new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) && url.includes('end=' + new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) ? [[Math.floor((T0 - 60_000) / 1000), 0, 0, 0, 100000, 0]] : candles(62);
    if (url.includes('series_ticker=KXBTC15M')) return { markets: [{ ticker: 'KXBTC15M-TEST-00' }] };
    if (url.includes('series_ticker')) return { markets: [] };
    return { markets: [{ ticker: 'KXBTC15M-TEST-00', floor_strike: 100000, status: st.status, result: st.result, close_time: close, yes_bid_dollars: st.yesBid.toFixed(4), yes_ask_dollars: st.yesAsk.toFixed(4), no_bid_dollars: (1 - st.yesAsk).toFixed(4), no_ask_dollars: (1 - st.yesBid).toFixed(4) }] };
  } });
  const orders = [], supCalls = [];
  const trader = {
    rules: () => ({ swing: true, swingCheap: false, maxTotalPct: 40, swingTradePct: 20 }),
    deployed: async () => ({ valueUSD: 100, inPlayUSD: 0 }),
    order: async (o) => { orders.push(o); return { sent: true, filled: o.count, avgYesFillPrice: o.action === 'buy' ? 0.25 : o.price }; },
  };
  const sw = createSwing({
    trader, dataDir, home, fetchImpl, now: () => t, sleep: async () => {},
    supervisor: async (p) => { supCalls.push(p); return { ok: true, action: 'pause', mins: 30, note: 'cooling off' }; },
  });

  await sw.step();
  assert.equal(orders.length, 1, 'bought on fair-value edge');
  assert.equal(sw.state().open['KXBTC15M-TEST-00'].entry, 0.25, 'stored actual fill price, not requested limit ask');

  // Next second at same spot & bid: previously dumped immediately at a loss because hold = fair - 0.7*fair*(1-fair) < bid!
  t += 1000;
  await sw.step();
  assert.equal(orders.filter((o) => o.action === 'sell').length, 0, 'must NOT self-dump 1s after buy while fair has not dropped');

  // Seed 2 consecutive losing exits in state and verify supervisor pauses new entries
  const saved = sw.state();
  saved.open = {};
  saved.history = [
    { at: new Date(t - 800).toISOString(), ticker: 'A', coin: 'BTC', mode: 'cheap', entry: 0.3, cents: -10, how: 'stop' },
    { at: new Date(t - 400).toISOString(), ticker: 'B', coin: 'ETH', mode: 'cheap', entry: 0.3, cents: -12, how: 'stop' },
  ];
  fs.writeFileSync(path.join(dataDir, 'kalshi-swing.json'), JSON.stringify(saved));
  t += 30_000;
  const beforeBuys = orders.filter((o) => o.action === 'buy').length;
  await sw.step();
  assert.equal(supCalls.length, 1, 'supervisor woken after 2 consecutive losses');
  assert.equal(orders.filter((o) => o.action === 'buy').length, beforeBuys, 'new entries paused by supervisor verdict');
});

test('antigravity supervisor is allowed to sell swing-owned positions', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-agy-'));
  fs.mkdirSync(path.join(home, '.local/share/kalshi-bot'), { recursive: true });
  fs.mkdirSync(path.join(home, '.local/state/kalshi-bot'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/share/kalshi-bot/rules.json'), JSON.stringify({ approved: true, mode: 'live', agentsAct: true }));
  fs.writeFileSync(path.join(home, '.local/state/kalshi-bot/swing-owned.json'), JSON.stringify({ tickers: ['KXBTC15M-1'] }));
  const writer = {
    market: async (t) => ({ market: { ticker: t, status: 'active', market_type: 'binary', yes_bid_dollars: '0.2000', yes_ask_dollars: '0.2200', price_ranges: [{ start: '0.0100', end: '0.9900', step: '0.0100' }] } }),
    createOrder: async (b) => ({ order_id: 'o1', fill_count: b.count, remaining_count: '0', average_fill_price: b.price }),
  };
  const reader = { read: async () => ({ market_positions: [{ ticker: 'KXBTC15M-1', position_fp: '5' }] }) };
  const trader = createKalshiTrader({ connection: { tradeAccess: async () => ({ mode: 'live', subaccount: 0, balanceUSD: 50, portfolioValueUSD: 5, reader, writer }) }, home });
  const r = await trader.order({ action: 'sell', outcome: 'yes', ticker: 'KXBTC15M-1', count: 5, price: 0.2, by: 'antigravity', confirm: true });
  assert.equal(r.sent, true);
});

test('live situational profit management: wakes Antigravity on gain pullback (+$7 peak) and take-profit instead of blind exits', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-prof-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'klh-prof-'));
  let t = Date.parse('2026-12-15T19:00:00Z');
  const st = {
    positions: [{ ticker: 'KXBTC15M-MANUAL', position_fp: '70.00', market_exposure_dollars: '40.6000' }], // 58¢ avg
    market: { status: 'active', yes_bid_dollars: '0.5800', yes_ask_dollars: '0.5900', no_bid_dollars: '0.4100', no_ask_dollars: '0.4200', close_time: '2026-12-15T19:15:00Z' },
  };
  const reader = { read: async (p) => p.startsWith('/portfolio/positions') ? { market_positions: st.positions } : p.startsWith('/portfolio/balance') ? { balance_dollars: '60' } : { orders: [], fills: [] } };
  const writer = { markets: async (ts) => ({ markets: ts.map((tk) => ({ ticker: tk, ...st.market })) }) };
  const orders = [], pushes = [], watches = [];
  const trader = { rules: () => ({ approved: true, stopLossPct: 35, takeProfitPct: 60, stopReview: ['longshot', 'tossup', 'favorite'] }), order: async (o) => { orders.push(o); return { sent: true, filled: o.count }; } };
  const live = createKalshiLive({
    connection: { tradeAccess: async () => ({ subaccount: 0, balanceUSD: 60, reader, writer }) },
    trader, dataDir, home, now: () => t, watcherName: 'Antigravity',
    push: async (x) => pushes.push(x),
    watch: async (p) => { watches.push(p); },
    setTimer: () => 0,
  });

  await live.tick(); watches.length = 0;
  // Rallies +10¢ to 68¢ (+$7.00 peak)
  st.market = { ...st.market, yes_bid_dollars: '0.6800', yes_ask_dollars: '0.6900' };
  t += 5_000;
  await live.tick();
  assert.match(live.digest(), /\+\$7\.00 pk 68¢/);
  assert.ok(!live.digest().includes('[swing]'), 'manual 15m position is NOT tagged [swing]');

  // Pulls back 6¢ from 68¢ peak to 62¢ (+$2.80 left): wakes Antigravity for PROFIT-PROTECT REVIEW before turning into a loss
  st.market = { ...st.market, yes_bid_dollars: '0.6200', yes_ask_dollars: '0.6300' };
  t += 5_000;
  await live.tick();
  assert.equal(orders.length, 0, 'no blind auto-sell');
  assert.equal(watches.length, 1);
  assert.match(watches[0].reason, /PROFIT-PROTECT REVIEW for KXBTC15M-MANUAL.*peaked 68¢, \+\$7\.00; now \+\$2\.80/);

  // Reaches take-profit zone (58 + 60% of 42 = 83.2¢ -> 85¢): wakes Antigravity for TAKE-PROFIT REVIEW instead of blind-selling
  st.market = { ...st.market, yes_bid_dollars: '0.8500', yes_ask_dollars: '0.8600' };
  t += 5_000;
  await live.tick();
  assert.equal(orders.length, 0, 'take-profit routed to Antigravity situational review');
  assert.equal(watches.length, 2);
  assert.match(watches[1].reason, /TAKE-PROFIT REVIEW for KXBTC15M-MANUAL.*reached 60% take-profit zone/);
});

test('swing cheap-side trailing profit lock: locks gain when a 33c->67c rally fades instead of riding to a stop-loss', async () => {
  const T0 = Date.parse('2026-12-15T18:45:00Z');
  let t = T0 + 9.5 * 60_000; // 5.5m left (SOL cheap slot positive)
  const st = { yesBid: 0.29, yesAsk: 0.30, status: 'active', result: null };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-trail-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'swh-trail-'));
  const close = new Date(T0 + 15 * 60_000).toISOString();
  const fetchImpl = async (url) => ({ json: async () => {
    if (url.includes('series_ticker=KXSOL15M')) return { markets: [{ ticker: 'KXSOL15M-TRAIL-00' }] };
    if (url.includes('series_ticker')) return { markets: [] };
    return { markets: [{ ticker: 'KXSOL15M-TRAIL-00', status: st.status, result: st.result, close_time: close, yes_bid_dollars: st.yesBid.toFixed(4), yes_ask_dollars: st.yesAsk.toFixed(4), no_bid_dollars: (1 - st.yesAsk).toFixed(4), no_ask_dollars: (1 - st.yesBid).toFixed(4) }] };
  } });
  const orders = [], posts = [];
  const trader = {
    rules: () => ({ swing: true, swingCheap: true, maxTotalPct: 40, swingTradePct: 20 }),
    deployed: async () => ({ valueUSD: 100, inPlayUSD: 0 }),
    order: async (o) => { orders.push(o); return { sent: true, filled: o.count, avgYesFillPrice: o.price }; },
  };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => t, post: async (x) => posts.push(x), sleep: async () => {} });

  await sw.step();
  assert.equal(orders.length, 1, 'entered cheap-side SOL YES @ 30c');

  // Rallies to 67c (+37c gain) — holds while climbing
  st.yesBid = 0.67; st.yesAsk = 0.68; t += 60_000;
  await sw.step();
  assert.equal(orders.length, 1, 'holds at peak');
  assert.equal(sw.state().open['KXSOL15M-TRAIL-00'].peakBid, 0.67);

  // Pulls back to 53c (below trailing floor 67 - 35%*37 = 54c): locks in solid profit instead of crashing to 25c stop!
  st.yesBid = 0.53; st.yesAsk = 0.54; t += 30_000;
  await sw.step();
  assert.equal(orders.length, 2, 'trailing profit lock triggered');
  assert.equal(orders[1].action, 'sell');
  assert.equal(orders[1].price, 0.53);
  assert.match(posts.at(-1), /Cheap-side profit lock \(peak 67¢\)/);
  assert.equal(sw.state().history.at(-1).how, 'trail');
  assert.ok(sw.state().history.at(-1).cents > 15, 'realized positive net gain');
});

test('hunt schedule skips burning slots when account balance is under $1', async () => {
  const { startHuntSchedule } = await import('../local-host/kalshi/hunt.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-low-'));
  const runs = [];
  const nowMs = Date.parse('2026-12-15T12:00:00Z');
  const fx = async () => ({ json: async () => ({ markets: [{ ticker: 'G-SOON', yes_sub_title: 'A', yes_bid_dollars: '0.4', yes_ask_dollars: '0.42', volume_24h_fp: '1000', expected_expiration_time: new Date(nowMs + 2 * 3600_000).toISOString() }] }) });
  const sch = startHuntSchedule({
    dataDir, fs, path, now: () => nowMs, fetchImpl: fx,
    rulesFn: () => ({ approved: true, caps: { deployTargetPct: 40 } }),
    deployedFn: async () => ({ valueUSD: 0.01, inPlayUSD: 0 }),
    post: async () => {},
    run: async () => { runs.push(1); return { code: 0, out: 'PASS: x' }; },
  });
  sch.stop();
  await sch.tick();
  assert.equal(runs.length, 0, 'did not run or burn a daily slot with $0.01 balance');
});
