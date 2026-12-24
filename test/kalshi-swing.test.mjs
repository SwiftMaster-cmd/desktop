import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSwing, swingOwned, fairUp, cheapScore } from '../local-host/kalshi/swing.mjs';

const T0 = Date.parse('2026-12-14T05:00:00Z'); // window opened at T0, closes T0+15m
// Fake Kalshi + Coinbase: yes = Kalshi YES mid (1¢ spread); spot = live BTC; BTC opened the window at 100000; σ ≈ 0.1%/min.
function rig({ value = 50, inPlay = 0, rules = { swingMaxAsk: 0.85 }, tk = 'KXBTC15M-X-00', minsIn = 4, result, fillOnSell = true, supervisor = null } = {}) {
  let t = T0 + minsIn * 60_000; const st = { yes: 0.5, freshYes: null, spot: 100000, strike: 100000, status: 'active', result, fillOnSell }, orders = [], posts = [], held = { inPlay };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'swh-'));
  const close = new Date(T0 + 15 * 60_000).toISOString(), series = tk.split('-')[0];
  const candles = n => Array.from({ length: n }, (_, i) => [Math.floor((t - (n - i) * 60_000) / 1000), 0, 0, 0, 100000 * Math.exp((i % 2 ? 1 : -1) * 0.0005), 0]);
  const mkMkt = y => ({ floor_strike: st.strike, ticker: tk, status: st.status, result: st.result, close_time: close, yes_bid_dollars: (y - 0.005).toFixed(4), yes_ask_dollars: (y + 0.005).toFixed(4), no_bid_dollars: (1 - y - 0.005).toFixed(4), no_ask_dollars: (1 - y + 0.005).toFixed(4) });
  const fetchImpl = async url => ({ json: async () => {
    if (url.includes('/ticker')) return { price: String(st.spot) };
    if (url.includes('/candles')) return url.includes(new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) && url.includes('end=' + new Date(T0).toISOString().replace(/\.\d{3}Z$/, 'Z')) ? [[Math.floor((T0 - 60_000) / 1000), 0, 0, 0, 100000, 0]] : candles(62);
    if (url.includes('series_ticker=' + series + '&') || url.endsWith('series_ticker=' + series)) return { markets: [{ ticker: tk }] };
    if (url.includes('series_ticker')) return { markets: [] };
    if (url.includes('/markets/' + tk)) return { market: mkMkt(st.freshYes ?? st.yes) };
    return { markets: [mkMkt(st.yes)] };
  } });
  const trader = { rules: () => ({ swing: true, maxTotalPct: 40, swingTradePct: 20, ...rules }), deployed: async () => ({ valueUSD: value, inPlayUSD: held.inPlay }),
    market: async () => mkMkt(st.freshYes ?? st.yes),
    order: async o => { orders.push(o); if (o.action === 'buy') { held.inPlay += o.count * o.price; return { sent: true, filled: o.count }; } return { sent: true, filled: st.fillOnSell ? o.count : 0 }; } };
  const sw = createSwing({ trader, dataDir, home, fetchImpl, now: () => t, post: async x => posts.push(x), sleep: async () => {}, supervisor });
  return { sw, st, orders, posts, home, dataDir, state: () => sw.state(), tick: async (ms = 1000) => { await sw.step(); t += ms; } };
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
  const r = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5 }); r.st.spot = 99870; r.st.yes = 0.3; await r.tick(); // SOL, 5.5 min left (spot aligned with 30¢ → cheap-side)
  const buy = r.orders.find(o => o.action === 'buy'); assert.ok(buy, 'bought SOL cheap side'); assert.equal(buy.outcome, 'yes'); assert.match(buy.why, /Cheap-side SOL: YES at 31c with 6 min left/);
  assert.ok(buy.count * buy.price <= 50 * 0.04 + 0.01, 'flat 4% size');
  r.st.yes = 0.28; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'small dip held');
  r.st.yes = 0.25; await r.tick(); assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /Cheap-side stop/);
  assert.equal(r.state().history.at(-1).how, 'stop');
  const b = rig({ tk: 'KXBTC15M-X-00', minsIn: 9.5, rules: {} }); b.st.spot = 99870; b.st.yes = 0.3; await b.tick(); // BTC 6 min: slot lost in history
  assert.equal(b.orders.filter(o => /Cheap-side/.test(o.why ?? '')).length, 0, 'no cheap-side buy in a losing slot');
  assert.ok(cheapScore('BTC', 6).score < 1);
});

test('cheap side holds to the result and records it; our own losses close a slot', async () => {
  const r = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5 }); r.st.spot = 99870; r.st.yes = 0.3; await r.tick(); assert.equal(r.orders.length, 1);
  r.st.status = 'finalized'; r.st.result = 'yes'; await r.tick();
  const h = r.state().history.at(-1); assert.equal(h.how, 'settled'); assert.ok(h.cents > 60, `won ${h.cents}`); assert.deepEqual(r.state().open, {});
  const losses = Array.from({ length: 30 }, () => ({ mode: 'cheap', coin: 'SOL', minute: 6, cents: -31 }));
  assert.ok(cheapScore('SOL', 6).score > 0); assert.ok(cheapScore('SOL', 6, losses).score < 0, 'own results take over');
});

test('small coins never buy early (>6m left), and trade late (<=6m left) in both cheap-side and fair-value', async () => {
  // Early at 8m left (minsIn: 7): blocked in both cheap-side and fair-value even with big edge
  const early = rig({ tk: 'KXHYPE15M-X-00', minsIn: 7, rules: {} }); early.st.spot = 100250; early.st.yes = 0.3; await early.tick();
  assert.equal(early.orders.length, 0, 'HYPE blocked at 8m left');
  const earlySol = rig({ tk: 'KXSOL15M-X-00', minsIn: 5, rules: {} }); earlySol.st.spot = 100300; earlySol.st.yes = 0.3; await earlySol.tick();
  assert.equal(earlySol.orders.length, 0, 'SOL blocked at 10m left');

  // Late cheap-side at 3m left (minsIn: 12.2): previously hard-blocked by N<20, now opens
  assert.ok(cheapScore('SOL', 3).score >= 1, 'SOL 3m open');
  assert.ok(cheapScore('XRP', 4).score >= 1, 'XRP 4m open');
  assert.ok(cheapScore('XRP', 3).score >= 1, 'XRP 3m open');
  const lateCheap = rig({ tk: 'KXXRP15M-X-00', minsIn: 12.2, rules: {} }); lateCheap.st.spot = 99910; lateCheap.st.yes = 0.3; await lateCheap.tick();
  const cBuy = lateCheap.orders.find(o => o.action === 'buy');
  assert.ok(cBuy, 'XRP bought late at 3m left');
  assert.match(cBuy.why, /Cheap-side XRP: YES at 31c with 3 min left/);

  // Late fair-value at 2.5m left (minsIn: 12.5): Coinbase spot confirms edge, capped at smallFairPct (8%)
  const lateFair = rig({ tk: 'KXXRP15M-X-00', minsIn: 12.5, rules: {} }); lateFair.st.spot = 100120; lateFair.st.yes = 0.35; await lateFair.tick();
  const fBuy = lateFair.orders.find(o => o.action === 'buy');
  assert.ok(fBuy, 'XRP bought late fair-value at 2.5m left');
  assert.match(fBuy.why, /Fair-value XRP/);
  assert.ok(fBuy.count * fBuy.price <= 50 * 0.08 + 0.05, 'small-coin fair-value capped at 8%');
});

test('stale-quote crash guard aborts buy when fresh ask crashed; sell loops back off and step 1c on urgent retry', async () => {
  // Crashing knife: batch says 29.5c ask, fresh quote already crashed to 12.5c -> must NOT buy
  const knife = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5, rules: {} });
  knife.st.spot = 99870; knife.st.yes = 0.29; knife.st.freshYes = 0.12;
  await knife.tick();
  assert.equal(knife.orders.length, 0, 'aborted crashing-knife buy on stale batch quote');

  // Unfilled urgent sell: backs off 4s (no 1s spam) and steps 1c below fresh bid on retry
  const r = rig({ tk: 'KXSOL15M-X-00', minsIn: 9.5, rules: {}, fillOnSell: false });
  r.st.spot = 99870; r.st.yes = 0.3; await r.tick();
  assert.equal(r.orders.length, 1, 'bought SOL cheap side');
  r.st.yes = 0.24; r.st.freshYes = 0.24;
  await r.tick(1000); // sell #1 fails (filled 0) at t0 -> advances to t0+1s
  await r.tick(1000); // t0+1s: must back off -> advances to t0+2s
  await r.tick(2500); // t0+2s: must back off -> advances to t0+4.5s
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 1, 'no 1-second runaway sell spam');
  await r.tick(1000); // t0+4.5s (>4s backoff): retries at freshBid - 1c
  const sells = r.orders.filter(o => o.action === 'sell');
  assert.equal(sells.length, 2, 'retried after 4s backoff');
  assert.ok(sells[1].price < sells[0].price, 'stepped down 1c on urgent stop retry');
});

test('no 2-second penny flips and max 1 entry per 15-minute market (no rapid rebuys)', async () => {
  // Buy ETH @ ~30.5c when fair ~43c, then bid ticks up +4.5c to 35c 2s later (+1.5c net, still well below fair): must HOLD
  const r = rig({ tk: 'KXETH15M-X-00', minsIn: 3, rules: {} });
  r.st.spot = 99940; r.st.yes = 0.30; await r.tick(2000);
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 1, 'entered ETH fair-value');
  r.st.yes = 0.355; await r.tick(2000);
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'blocks 2-second penny flip');

  // Once bid catches up to fair (45c), sells cleanly and refuses to re-enter the same 15m market even after 25s cooldown
  r.st.yes = 0.46; await r.tick(25_000);
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 1, 'takes real profit at fair');
  r.st.yes = 0.30; await r.tick(1000);
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 1, 'never re-enters the same 15m ticker');
});

const FAIR_SWING = { swingHoldSec: 0, swingExit: 'fair', swingMinAsk: 0.5, swingMaxAsk: 0.85, swingEnterMin: 5, swingEnterMax: 14, swingCheap: false };

test('fair swing: buys a 50–85¢ side under fair, sells the moment Kalshi catches up; holds through a dip (no stop)', async () => {
  const r = rig({ rules: FAIR_SWING }); r.st.spot = 100200; r.st.yes = 0.55; // fair ≈ 73%, ask 55.5¢
  await r.tick(); assert.equal(r.orders.filter(o => o.action === 'buy').length, 1);
  r.st.spot = 99950; r.st.yes = 0.42; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'no stop on a dip');
  r.st.spot = 100200; r.st.yes = 0.74; await r.tick();
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /swing: .* caught up to fair/);
});

test('fair swing: never buys under the 50¢ floor or outside the 5–14 min window', async () => {
  const cheap = rig({ rules: FAIR_SWING }); cheap.st.spot = 100050; cheap.st.yes = 0.45; await cheap.tick();
  assert.equal(cheap.orders.length, 0, '45¢ is under the floor');
  const late = rig({ rules: FAIR_SWING, minsIn: 11 }); late.st.spot = 100200; late.st.yes = 0.6; await late.tick();
  assert.equal(late.orders.length, 0, '4 min left is outside the window');
});

test('fair swing: sells with a minute left instead of riding to the result', async () => {
  const r = rig({ rules: FAIR_SWING }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100030; r.st.yes = 0.52; await r.tick(9.3 * 60_000); await r.tick();
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /closing soon/);
});

test('fair swing: holds a likely winner through the close exit (swingHoldWin)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingHoldWin: 0.7 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100400; r.st.yes = 0.80; await r.tick(9.3 * 60_000); await r.tick();
  const sells = r.orders.filter(o => o.action === 'sell');
  assert.ok(!sells.length || !/closing soon/.test(r.posts.at(-1) ?? ''), 'a 70%+ winner is not sold at the 2-min exit');
  const lose = rig({ rules: { ...FAIR_SWING, swingHoldWin: 0.7 } }); lose.st.spot = 100200; lose.st.yes = 0.55; await lose.tick();
  lose.st.spot = 100030; lose.st.yes = 0.52; await lose.tick(9.3 * 60_000); await lose.tick();
  assert.equal(lose.orders.at(-1).action, 'sell'); assert.match(lose.posts.at(-1), /closing soon/);
});

test('fair swing: a held winner still sells if its bid drops under the hold stop', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingHoldWin: 0.5, swingHoldStop: 0.95 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100150; r.st.yes = 0.60; await r.tick(9.3 * 60_000); await r.tick();
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /hold stop|caught up/);
});

test('fair swing 3-stage hold: falls under the hold price by swingHoldDrop → sells', async () => {
  const R = { ...FAIR_SWING, swingHoldWin: 0.5, swingHoldDrop: 0.09, swingHoldBack: true };
  const r = rig({ rules: R }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100400; r.st.yes = 0.74; await r.tick(9.3 * 60_000); await r.tick();
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'held at the 2-min mark: ' + r.posts.join(' | '));
  r.st.yes = 0.69; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, '5¢ dip: wait');
  r.st.yes = 0.64; await r.tick(); assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /fell .* under the 74¢ hold price/);
});

test('fair swing 3-stage hold: rises past the hold price and comes back → cashes out', async () => {
  const R = { ...FAIR_SWING, swingHoldWin: 0.5, swingHoldDrop: 0.09, swingHoldBack: true };
  const r = rig({ rules: R }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100400; r.st.yes = 0.74; await r.tick(9.3 * 60_000); await r.tick();
  assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'held');
  r.st.yes = 0.83; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'still rising: hold');
  r.st.yes = 0.74; await r.tick(); assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /came back/);
});

test('fair swing 3-stage hold: dips under, recovers to the hold price → cashes out', async () => {
  const R = { ...FAIR_SWING, swingHoldWin: 0.5, swingHoldDrop: 0.09, swingHoldBack: true };
  const r = rig({ rules: R }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100400; r.st.yes = 0.74; await r.tick(9.3 * 60_000); await r.tick();
  r.st.yes = 0.68; await r.tick(); assert.equal(r.orders.filter(o => o.action === 'sell').length, 0, 'dip: wait');
  r.st.yes = 0.74; await r.tick(); assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /back to the 74¢/);
});

test('fair value uses Kalshi\'s own line (floor_strike) over the Coinbase minute close', async () => {
  const r = rig({ rules: FAIR_SWING }); r.st.spot = 100200; r.st.yes = 0.55; r.st.strike = 100400; await r.tick();
  assert.equal(r.orders.filter(o => o.action === 'buy' && o.outcome === 'yes').length, 0, 'BTC is under Kalshi\'s line: YES is not cheap');
});

test('prediction check: picks coming true far less than priced → real buys stop, pretend trades go on', async () => {
  const r = rig({ rules: FAIR_SWING });
  const calib = Array.from({ length: 14 }, (_, i) => ({ v: 2, tk: 'KXBTC15M-OLD-' + i, side: 'yes', prob: 0.67, price: 0.55, close: 0, won: i < 4 }));
  fs.mkdirSync(r.dataDir, { recursive: true }); fs.writeFileSync(path.join(r.dataDir, 'kalshi-swing.json'), JSON.stringify({ open: {}, cooldown: {}, stats: { trades: 0, pnl: 0 }, calib }));
  r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  assert.equal(r.orders.filter(o => o.action === 'buy').length, 0, 'no real buy');
  assert.match(r.posts.join(' '), /Prediction check: .* won 29%/);
  assert.ok(Object.keys(r.state().paper ?? {}).length === 1, 'pretend trade instead');
});

test('fair swing percent stop: bid 40% under the buy sells even when the cents stop is far away (swingStopPct)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingStopCents: 0.4, swingStopPct: 0.4 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100300; r.st.yes = 0.32; await r.tick();             // 56¢ buy, bid ~31¢: 45% under, only 25¢ under
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /stop-loss: .*% under the 56¢ buy/);
});

test('fair swing loss cool-off: after a real loss, no real buys for swingLossPauseMin (pretend only)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingStopPct: 0.4, swingLossPauseMin: 15 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100300; r.st.yes = 0.32; await r.tick();             // stopped out at a loss
  assert.ok(r.state().lossPauseUntil > 0);
  const n = r.orders.length; r.st.spot = 100200; r.st.yes = 0.55; await r.tick(60_000);
  assert.equal(r.orders.length, n, 'no real buy during the cool-off');
});

test('fair swing backstop: bid 40¢ under the buy sells (swingStopCents)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingStopCents: 0.4 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  r.st.spot = 100300; r.st.yes = 0.14; await r.tick();
  assert.equal(r.orders.at(-1).action, 'sell'); assert.match(r.posts.at(-1), /stop-loss: .* under the 56¢ buy/);
});

test('fair swing buy leniency: offers the ask + swingBuySlip (capped at 3¢)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingBuySlip: 0.01 } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  const b = r.orders.find(o => o.action === 'buy'); assert.ok(b); assert.equal(b.price, 0.57, 'ask 56¢ + 1¢');
  const z = rig({ rules: FAIR_SWING }); z.st.spot = 100200; z.st.yes = 0.55; await z.tick();
  assert.equal(z.orders.find(o => o.action === 'buy').price, 0.56, 'no leniency by default');
});

test('fair swing swingFlat: same stake every buy (the swingTradePct cap), not scaled by the edge', async () => {
  const stake = async (rules) => { const r = rig({ rules: { ...FAIR_SWING, ...rules } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
    const b = r.orders.find(o => o.action === 'buy'); return b ? b.count * b.price : 0; };
  const kelly = await stake({ swingTradePct: 20 }), flat = await stake({ swingTradePct: 20, swingFlat: true });
  assert.ok(flat > 0 && flat >= kelly, `flat ${flat} vs edge-sized ${kelly}`);
  const flat10 = await stake({ swingTradePct: 10, swingFlat: true }); assert.ok(Math.abs(flat10 * 2 - flat) < 0.1 * flat, 'flat follows the % setting');
});

test('fair swing swingSmallPct: alt coins stake their own (smaller) %', async () => {
  const { createSwing } = await import('../local-host/kalshi/swing.mjs'); assert.ok(createSwing);
  const src = (await import('node:fs')).readFileSync(new URL('../local-host/kalshi/swing.mjs', import.meta.url), 'utf8');
  assert.match(src, /num\(R2\.swingSmallPct\) \?\? O\.smallFairPct/);
});

test('fair swing: only the coins listed', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingCoins: ['ETH'] } }); r.st.spot = 100200; r.st.yes = 0.55; await r.tick();
  assert.equal(r.orders.length, 0);
});

test('fair swing: AI pause lasts 15 min with pretend trades, then the AI checks again and turns it back on', async () => {
  const calls = []; let verdict = 'pause';
  const r = rig({ rules: FAIR_SWING, supervisor: async (p) => { calls.push(p); return { action: verdict }; } });
  r.st.spot = 100200; r.st.yes = 0.55; await r.tick();             // real buy
  r.st.yes = 0.74; await r.tick(15 * 60_000);                       // real sell; clock starts
  await r.tick();                                                     // 15 min later → first check-in → pause
  assert.equal(calls.length, 1); assert.ok(r.state().supervisor.pauseUntil > 0);
  const st = r.state(); assert.ok(st.supervisor.pauseUntil - Date.parse(st.supervisor.lastVerdict.at) <= 15 * 60_000);
  const { judgeSwing, swingJudgePrompt } = await import('../local-host/kalshi/antigravity-watch.mjs');
  assert.match(swingJudgePrompt({ paper: [{ cents: 5, entry: 0.6 }], paused: true }), /Pretend trades while paused: 1 trades, 1 green/);
  assert.doesNotMatch(swingJudgePrompt({}), /--confirm|sell TICKER/);
  const j = await judgeSwing({ paused: true }, { run: async () => ({ text: 'ok\nVERDICT: CONTINUE — pretend trades recovered' }) });
  assert.equal(j.action, 'continue');
  verdict = 'continue'; await r.tick(15 * 60_000 + 1000); await r.tick();
  assert.equal(calls.length, 2, 'checked again after 15 min with no new real trades'); assert.equal(calls[1].paused, true);
  assert.equal(r.state().supervisor.pauseUntil, 0, 'back on');
});

test('fair swing: the edge must hold for 60 s before buying (no buying 1-second blips)', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingHoldSec: 60 } }); r.st.spot = 100200; r.st.yes = 0.55;
  await r.tick(30_000); assert.equal(r.orders.length, 0, 'first sight');
  await r.tick(31_000); assert.equal(r.orders.length, 0, '30 s in');
  await r.tick(); assert.equal(r.orders.filter(o => o.action === 'buy').length, 1, 'held 61 s → buys');
  const b = rig({ rules: { ...FAIR_SWING, swingHoldSec: 60 } }); b.st.spot = 100200; b.st.yes = 0.55;
  await b.tick(30_000); b.st.yes = 0.75; await b.tick(31_000); b.st.yes = 0.55; await b.tick();
  assert.equal(b.orders.length, 0, 'edge vanished in between → clock restarts');
});

test('fair swing paper mode: live prices, pretend trades only, never an order', async () => {
  const r = rig({ rules: { ...FAIR_SWING, swingPaper: true } }); r.st.spot = 100200; r.st.yes = 0.55;
  await r.tick(); assert.equal(r.orders.length, 0);
  assert.ok(r.state().paper['KXBTC15M-X-00'], 'pretend buy recorded');
  r.st.yes = 0.74; await r.tick();
  const h = r.state().paperHist; assert.equal(h.length, 1); assert.ok(h[0].cents > 10, String(h[0].cents)); assert.equal(r.orders.length, 0);
});

test('fair swing: changing the swing settings starts a fresh trial — pause lifted, old trades no longer judged', async () => {
  const calls = []; const rules = { ...FAIR_SWING };
  const r = rig({ rules, supervisor: async (p) => { calls.push(p); return { action: 'pause' }; } });
  r.st.spot = 100200; r.st.yes = 0.55; await r.tick(); r.st.yes = 0.74; await r.tick(15 * 60_000); await r.tick();
  assert.ok(r.state().supervisor.pauseUntil > 0, 'paused'); assert.equal(calls[0].recent.length, 1);
  rules.swingMaxAsk = 0.59; await r.tick();
  const st = r.state(); assert.equal(st.supervisor.pauseUntil, 0, 'new settings lift the pause'); assert.ok(st.epochAt);
  assert.equal(st.history.length, 1, 'old trades are kept, just not judged');
});
