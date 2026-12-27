import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKalshiLive, readLive, watchTicker } from '../local-host/kalshi/live.mjs';

function fake() {
  const st = { orders: [], positions: [], fills: [], balance: '10.0000', market: { status: 'active', yes_bid_dollars: '0.4000', yes_ask_dollars: '0.4200', no_bid_dollars: '0.5800', no_ask_dollars: '0.6000', close_time: '2026-12-20T00:00:00Z' }, reads: 0, fail: null };
  const reader = { read: async p => { st.reads++; if (st.fail) { const e = new Error('x'); e.status = st.fail; throw e; }
    if (p.startsWith('/portfolio/orders')) return { orders: st.orders }; if (p.startsWith('/portfolio/positions')) return { market_positions: st.positions };
    if (p.startsWith('/portfolio/fills')) return { fills: st.fills }; if (p.startsWith('/portfolio/balance')) return { balance_dollars: st.balance }; throw new Error(p); } };
  const writer = { markets: async ts => { st.reads++; return { markets: ts.map(t => ({ ticker: t, ...st.market })) }; } };
  return { st, connection: { tradeAccess: async () => ({ subaccount: 0, balanceUSD: 10, reader, writer }) } };
}
function setup(opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-')), home = fs.mkdtempSync(path.join(os.tmpdir(), 'klh-'));
  const f = fake(), clock = { t: Date.parse('2026-12-16T18:00:00Z') }, pushes = [], wakes = [], timers = [];
  const live = createKalshiLive({ connection: f.connection, dataDir, home, now: () => clock.t, push: async x => pushes.push(x), wake: async p => { wakes.push(p); return opts.wakeResult ?? 'ok'; }, setTimer: (fn, ms) => (timers.push(ms), 0), ...opts });
  return { ...f, live, dataDir, clock, pushes, wakes, timers };
}

test('idle account: cheap 60s checks, no digest, no wake', async () => {
  const s = setup(); await s.live.tick(); s.timers.length = 0; s.st.reads = 0;
  await s.live.tick();
  assert.equal(s.st.reads, 2, 'only orders + positions while idle');
  assert.equal(readLive(s.dataDir), null); assert.equal(s.wakes.length, 0);
});

test('position in play: 3s polling, compact digest, fill pushes and wakes the model once', async () => {
  const s = setup(); s.st.positions = [{ ticker: 'KX-A', position_fp: '5.00', market_exposure_dollars: '2.1000' }];
  await s.live.tick();
  const d = readLive(s.dataDir, { now: s.clock.t }); assert.ok(d); assert.match(d.digest, /KX-A YES 5 cost \$2\.10 now 40¢\/42¢/);
  assert.ok(d.digest.length <= 900); assert.equal(s.wakes.length, 0, 'first sample only primes');
  s.st.fills = [{ fill_id: 'f1', ticker: 'KX-A', side: 'yes', action: 'buy', count_fp: '5.00', yes_price_dollars: '0.4200', order_id: 'o1' }];
  s.clock.t += 3000; const next = await s.live.tick();
  assert.equal(s.pushes.length, 1); assert.match(s.pushes[0], /Filled: buy 5 YES KX-A @ 42¢/);
  assert.equal(s.wakes.length, 1); assert.match(s.wakes[0].events[0].text, /Filled/);
  assert.equal(next, 3000);
});

test('wakes are coalesced, gapped and capped; busy model retries later', async () => {
  const s = setup({ wakeResult: 'busy' }); s.st.positions = [{ ticker: 'KX-A', position_fp: '-3' }];
  await s.live.tick();
  s.st.market = { ...s.st.market, no_bid_dollars: '0.7000', no_ask_dollars: '0.7200' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(s.wakes.length, 1); assert.match(s.wakes[0].events[0].text, /NO 59¢ → 71¢/);
  s.clock.t += 3000; await s.live.tick(); assert.equal(s.wakes.length, 1, 'gap respected');
  s.clock.t += 42_000; await s.live.tick(); assert.equal(s.wakes.length, 2, 'busy batch retried');
});

test('small moves are noted in the digest without waking; closing soon is high', async () => {
  const s = setup(); s.st.positions = [{ ticker: 'KX-A', position_fp: '2' }]; await s.live.tick();
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.4300', yes_ask_dollars: '0.4500' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(s.wakes.length, 0); assert.match(readLive(s.dataDir, { now: s.clock.t }).digest, /41¢ → 44¢/);
  s.st.market = { ...s.st.market, close_time: new Date(s.clock.t + 10 * 60_000).toISOString() }; s.clock.t += 3000; await s.live.tick();
  assert.match(s.pushes.at(-1), /closes in 10 min/); assert.equal(s.wakes.length, 1);
});

test('rate limits back off instead of hammering', async () => {
  const s = setup(); s.st.fail = 429;
  assert.deepEqual([await s.live.tick(), await s.live.tick()], [10_000, 20_000]);
});

test('watch list: bounded, expiring, validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'klw-')), t = Date.now();
  for (let i = 0; i < 6; i++) watchTicker(dir, 'KX-' + i, 10, t);
  assert.throws(() => watchTicker(dir, 'KX-7', 10, t), /6 markets/);
  assert.throws(() => watchTicker(dir, '../x', 10, t), /Invalid/);
  assert.equal(Object.keys(watchTicker(dir, 'KX-7', 10, t + 11 * 60_000).watching).length, 1, 'expired entries drop');
});

test('ownerWake: tiny prompt for a 4k model, read-only tools, saved in a "Kalshi live" chat, busy when owner is chatting', async () => {
  const { createMemberSpace } = await import('../local-host/member-space.mjs');
  const { createLocalAiTools } = await import('../local-host/local-ai-tools.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-'));
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify({ _owner: { ollama: 'http://gpu:11434', model: 'qwen3.5:4b' } }));
  const bodies = [];
  const space = createMemberSpace({ dataDir, kalshiRules: path.join(dataDir, 'no-rules.json'), localTools: createLocalAiTools({ dataDir }), fetchImpl: async (url, o) => { bodies.push(JSON.parse(o.body)); return Response.json({ message: { content: 'Your YES filled at 42¢; market closes in 3 days.' } }); } });
  const out = await space.ownerWake({ digest: 'Kalshi live 12:00 · cash $10.00 · 1 position', events: [{ text: 'Filled: buy 5 YES KX-A @ 42¢' }] });
  assert.match(out, /filled at 42¢/);
  const b = bodies[0], size = JSON.stringify(b.messages).length + JSON.stringify(b.tools).length;
  assert.ok(size < 4500, 'prompt stays far under a 4k-token window: ' + size);
  assert.deepEqual(b.tools.map(t => t.function.name).sort(), ['kalshi_live', 'kalshi_market', 'kalshi_rules']);
  assert.ok(!b.tools.some(t => /buy|sell|cancel|stop/.test(t.function.name)));
  const sid = JSON.parse(fs.readFileSync(path.join(dataDir, 'kalshi-live-session.json'))).id;
  const sessions = JSON.parse(fs.readFileSync(path.join(dataDir, 'members/_owner-local/sessions.json')));
  assert.equal(sessions[0].id, sid); assert.equal(sessions[0].title, 'Kalshi live');
});

test('owner stop-loss / take-profit: code sells the whole position with a floor below the bid (so a falling market still fills), once per minute', async () => {
  const orders = []; let R = { approved: true, exitMode: 'flat', stopLossPct: 25, takeProfitPct: null };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '5.00', market_exposure_dollars: '2.5000' }]; // avg 50¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5000' };
  await s.live.tick(); assert.equal(orders.length, 0, 'first sample only primes');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.4000' }; s.clock.t += 61_000; await s.live.tick(); // bid 40¢ > 37.5¢
  assert.equal(orders.length, 0);
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3500' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1); assert.deepEqual({ ...orders[0] }, { action: 'sell', outcome: 'yes', ticker: 'KX-A', count: 5, price: 0.25, mode: 'live', confirm: true, owner: true, by: 'auto-stop-loss' });
  assert.match(s.pushes.at(-1), /Auto stop-loss: sold 5\/5 YES KX-A @ 35¢/);
  s.clock.t += 3000; await s.live.tick(); assert.equal(orders.length, 1, 'no repeat within a minute');
  R = { approved: true, exitMode: 'flat', stopLossPct: null, takeProfitPct: 20 }; s.st.market = { ...s.st.market, yes_bid_dollars: '0.6100' }; s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.at(-1).by, 'auto-take-profit');
});

test('holdCrypto: crypto positions are held to the result (no auto stop/take), other markets still exit', async () => {
  // Owner, Dec 27 ("Run it"): Dan's replay showed crypto stop-loss sells lost $123 in a week vs holding (67 stops, 34 would have won).
  for (const [tk, sells] of [['KXBTC15M-26DEC271200-00', 0], ['KX-A', 1]]) {
    const orders = []; const R = { approved: true, exitMode: 'flat', stopLossPct: 25, takeProfitPct: 20, holdCrypto: true };
    const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
    const s = setup({ trader }); s.st.positions = [{ ticker: tk, position_fp: '5.00', market_exposure_dollars: '2.5000' }];
    s.st.market = { ...s.st.market, ticker: tk, yes_bid_dollars: '0.5000' }; await s.live.tick();
    s.st.market = { ...s.st.market, yes_bid_dollars: '0.3000' }; s.clock.t += 61_000; await s.live.tick();
    assert.equal(orders.length, sells, tk);
  }
});

test('risk exits scale with the entry price: favorites get tight stops, every take-profit is reachable', async () => {
  const orders = []; const R = { approved: true, stopLossPct: 35, takeProfitPct: 60 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '7.0000' }]; // 70¢ favorite
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.7000', yes_ask_dollars: '0.7200' }; await s.live.tick();
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.6000' }; s.clock.t += 61_000; await s.live.tick(); assert.equal(orders.length, 0, '60¢ is above the 59.5¢ stop');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5900' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.at(-1).by, 'auto-stop-loss');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.8800' }; s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.at(-1).by, 'auto-take-profit', '70 + 60% of 30 = 88¢');
});

test('ownerWake with rules.wakeActs=true gets buy/sell/cancel tools and an act prompt', async () => {
  const { createMemberSpace } = await import('../local-host/member-space.mjs');
  const { createLocalAiTools } = await import('../local-host/local-ai-tools.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-')), rules = path.join(dataDir, 'rules.json');
  fs.writeFileSync(path.join(dataDir, 'members.json'), JSON.stringify({ _owner: { ollama: 'http://gpu:11434', model: 'qwen3.5:4b' } }));
  fs.writeFileSync(rules, JSON.stringify({ wakeActs: true }));
  const bodies = [];
  const space = createMemberSpace({ dataDir, kalshiRules: rules, localTools: createLocalAiTools({ dataDir }), fetchImpl: async (url, o) => { bodies.push(JSON.parse(o.body)); return Response.json({ message: { content: 'Held; nothing to do.' } }); } });
  await space.ownerWake({ digest: 'x', events: [{ text: 'KX-A YES 50¢ → 40¢' }] });
  assert.deepEqual(bodies[0].tools.map(t => t.function.name).sort(), ['kalshi_buy', 'kalshi_cancel', 'kalshi_live', 'kalshi_market', 'kalshi_rules', 'kalshi_sell']);
  assert.match(bodies[0].messages[0].content, /authority to act/);
});

test('Claude watch: wakes on events and on a heartbeat while in play, gapped and capped, independent of the Local AI', async () => {
  const calls = []; const s = setup({ watch: async p => { calls.push(p); }, wake: async () => null, limits: { watchGapMs: 120_000, watchBeatMs: 600_000, watchPerHour: 3 } });
  s.st.positions = [{ ticker: 'KX-A', position_fp: '5.00', market_exposure_dollars: '2.0000' }];
  await s.live.tick(); assert.equal(calls.length, 1, 'first in-play tick is a routine check'); assert.match(calls[0].reason, /routine/);
  s.st.fills = [{ fill_id: 'f1', ticker: 'KX-A', side: 'yes', action: 'buy', count_fp: '1', yes_price_dollars: '0.4' }];
  s.clock.t += 3000; await s.live.tick(); assert.equal(calls.length, 1, 'event waits for the 2-min gap');
  s.clock.t += 120_000; await s.live.tick(); assert.equal(calls.length, 2); assert.match(calls[1].events[0].text, /Filled/);
  s.clock.t += 300_000; await s.live.tick(); assert.equal(calls.length, 2, 'no heartbeat before 10 min');
  s.clock.t += 300_000; await s.live.tick(); assert.equal(calls.length, 3);
  s.clock.t += 600_000; await s.live.tick(); assert.equal(calls.length, 3, 'hourly cap');
});

test('Claude watch prompt + report: only the kalshi CLI, ACTED always posted, HELD only with events', async () => {
  const { watchPrompt, claudeWatch } = await import('../local-host/kalshi/claude-watch.mjs');
  assert.match(watchPrompt({ digest: 'd', events: [], reason: 'r' }), /kalshi rules/);
  const posts = [];
  await claudeWatch({ digest: 'd', events: [], reason: 'r' }, { run: async () => ({ code: 0, out: 'x\nHELD: fine' }), post: async t => posts.push(t) });
  assert.equal(posts.length, 0);
  await claudeWatch({ digest: 'd', events: [], reason: 'r' }, { run: async () => ({ code: 0, out: 'ACTED: sold 3 YES KX-A' }), post: async t => posts.push(t) });
  assert.match(posts[0], /Claude on watch — ACTED: sold 3/);
  await claudeWatch({ digest: 'd', events: [{ text: 'x' }], reason: 'r' }, { run: async () => ({ code: 1, out: '', err: 'boom' }), post: async t => posts.push(t) });
  assert.match(posts[1], /couldn't finish: boom/);
});

test('longshot stop hit: Claude reviews (with the original reason) instead of a blind sell; others still auto-sell', async () => {
  const orders = [], calls = []; const R = { approved: true, stopLossPct: 35, takeProfitPct: 60 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader, watch: async p => { calls.push(p); } });
  s.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '2.0000' }]; // 20¢ longshot
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.2000', yes_ask_dollars: '0.2200' }; await s.live.tick(); calls.length = 0;
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.1200' }; s.clock.t += 61_000; await s.live.tick(); // stop = 20 - 35% of 20 = 13¢
  assert.equal(orders.length, 0, 'no blind sell on a longshot');
  assert.match(s.pushes.at(-1), /Stop hit on KX-A \(longshot\).*Claude reviewing/);
  assert.equal(calls.length, 1); assert.match(calls[0].reason, /STOP-LOSS REVIEW for KX-A.*winner in a losing position.*HOLD.*SELL all 10/s);
  s.clock.t += 61_000; await s.live.tick(); assert.ok(!calls.at(-1).reason.startsWith('STOP-LOSS'), 'no re-review within 10 min');
  R.stopReview = null; s.clock.t += 61_000; await s.live.tick(); assert.equal(orders.at(-1).by, 'auto-stop-loss', 'review off = auto-sell');
});

test('rule changes and previews never make the watch think something is in play', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'klh-')); fs.mkdirSync(path.join(home, '.local/state/kalshi-bot'), { recursive: true });
  const at = new Date(Date.parse('2026-12-16T18:00:00Z') - 60_000).toISOString();
  fs.writeFileSync(path.join(home, '.local/state/kalshi-bot/trades.jsonl'), [{ at, type: 'rules', key: 'x' }, { at, type: 'order', dry: true }, { at, type: 'order', dry: false, accepted: false }].map(JSON.stringify).join('\n'));
  const calls = []; const t = setup({ home, watch: async p => calls.push(p) });
  await t.live.tick(); assert.equal(readLive(t.dataDir), null); assert.equal(calls.length, 0);
});

test('stopByMin: the stop tightens as the close nears', async () => {
  const orders = []; const R = { approved: true, exitMode: 'flat', stopLossPct: null, stopByMin: [{ min: 2, pct: 10 }, { min: 15, pct: 40 }] };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '5.00', market_exposure_dollars: '2.5000' }]; // avg 50¢, bid 40¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5000', close_time: new Date(s.clock.t + 10 * 60_000).toISOString() };
  await s.live.tick(); s.st.market = { ...s.st.market, yes_bid_dollars: '0.4000' }; s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.length, 0, '10 min left: 40% stop (30¢) not hit at 40¢');
  s.clock.t += 9 * 60_000; await s.live.tick(); s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1, 'under 2 min left: 10% stop (45¢) hit at 40¢'); assert.equal(orders[0].by, 'auto-stop-loss');
});

test('stop is spread-aware: a fresh buy whose bid sits far under the price paid is not dumped (Dec 20 crypto stop-outs)', async () => {
  const orders = []; const R = { approved: true, stopLossPct: 20, smartStop: true };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '50.00', market_exposure_dollars: '47.5000' }]; // paid 95¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.7500', yes_ask_dollars: '0.9500', close_time: new Date(s.clock.t + 10 * 60_000).toISOString() };
  await s.live.tick(); s.clock.t += 9000; await s.live.tick(); assert.equal(orders.length, 0, 'inside the 60s grace');
  s.clock.t += 61_000; await s.live.tick(); assert.equal(orders.length, 0, 'bid still at its first 75¢: stop is 70¢, measured from there');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.6900' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1); assert.equal(orders[0].by, 'auto-stop-loss'); assert.equal(orders[0].price, 0.63);
});

test('15-min crypto: the stop holds while the coin is still on our side of the target, and sells once it crosses', async () => {
  const orders = []; const R = { approved: true, stopLossPct: 20, smartStop: true }; let spot = 46_400;
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader, spotPrice: async prod => { assert.equal(prod, 'BTC-USD'); return spot; } });
  s.st.positions = [{ ticker: 'KXBTC15M-26DEC201715-15', position_fp: '10.00', market_exposure_dollars: '8.5000' }]; // YES (Up) at 85¢
  s.st.market = { ...s.st.market, ticker: 'KXBTC15M-26DEC201715-15', yes_sub_title: 'Target Price: $46,368.26', yes_bid_dollars: '0.8500', yes_ask_dollars: '0.8700', close_time: new Date(s.clock.t + 8 * 60_000).toISOString() };
  await s.live.tick();
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5400' }; s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.length, 0, 'BTC still above target: hold through the dip');
  spot = 46_300; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1, 'BTC under target: the stop sells'); assert.equal(orders[0].by, 'auto-stop-loss');
});

test('stopGraceSec: the standard stop waits that long after a buy before it can sell', async () => {
  const orders = []; const R = { approved: true, exitMode: 'flat', stopLossPct: 25, stopGraceSec: 90 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '5.00', market_exposure_dollars: '2.5000' }];
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3000' }; await s.live.tick();
  s.clock.t += 8000; await s.live.tick(); assert.equal(orders.length, 0, '8s after the buy: no instant sell');
  s.clock.t += 85_000; await s.live.tick(); assert.equal(orders.length, 1, 'after 90s the standard stop applies'); assert.equal(orders[0].by, 'auto-stop-loss');
});

test('stopHoldPct: no stop-loss while the held side still bids at or above the line (Dec 20: 86¢ BTC Down stopped at 79¢, then won)', async () => {
  const orders = []; const R = { approved: true, stopLossPct: 35, stopHoldPct: 60 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '55.00', market_exposure_dollars: '47.3000' }]; // paid 86¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.7900', yes_ask_dollars: '0.8000' };
  await s.live.tick(); s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.length, 0, '79¢ is past the 81¢ stop but still above 60%: hold');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5500' }; s.clock.t += 61_000; await s.live.tick();
  assert.equal(orders.length, 1, 'under 60%: the stop sells'); assert.equal(orders[0].by, 'auto-stop-loss');
});

test('swing preset exits: 5% stop from the first bid, trailing take-profit off the peak', async () => {
  const orders = []; const R = { approved: true, exitMode: 'flat', stopLossPct: 5, stopFrom: 'bid', stopGraceSec: 20, trailPct: 30, trailMinPct: 10, takeProfitPct: 60 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '4.0000' }]; // paid 40¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3900', yes_ask_dollars: '0.4000' }; await s.live.tick(); // first bid 39¢ → stop 37.05¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3800' }; s.clock.t += 30_000; await s.live.tick(); assert.equal(orders.length, 0, '38¢: the spread alone does not stop it');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.5000' }; s.clock.t += 3000; await s.live.tick(); assert.equal(orders.length, 0, 'rising: hold');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.4700' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1, 'gave back 30% of the 10¢ peak gain'); assert.equal(orders[0].by, 'auto-trail-profit');
  const o2 = []; const R2 = { ...R }; const s2 = setup({ trader: { rules: () => R2, order: async o => { o2.push(o); return { sent: true, filled: o.count }; } } });
  s2.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '4.0000' }];
  s2.st.market = { ...s2.st.market, yes_bid_dollars: '0.3900', yes_ask_dollars: '0.4000' }; await s2.live.tick();
  s2.st.market = { ...s2.st.market, yes_bid_dollars: '0.3700' }; s2.clock.t += 30_000; await s2.live.tick();
  assert.equal(o2.length, 1); assert.equal(o2[0].by, 'auto-stop-loss');
});

test('sellSlipCents: exits sell within N cents of the bid and retry 10s later instead of dumping into a thin book', async () => {
  const orders = []; const R = { approved: true, exitMode: 'flat', stopLossPct: 5, sellSlipCents: 2 };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: 0 }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '4.0000' }]; // 40¢
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.4000' }; await s.live.tick();
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3700' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1); assert.equal(orders[0].price, 0.35);
  s.clock.t += 5000; await s.live.tick(); assert.equal(orders.length, 1, 'no retry before 10s');
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3600' }; s.clock.t += 6000; await s.live.tick();
  assert.equal(orders.length, 2); assert.equal(orders[1].price, 0.34);
});

test('swingExits: cheap positions use the swing exits, favorites keep the account stop', async () => {
  const orders = []; const R = { approved: true, stopLossPct: 50, swingExits: { exitMode: 'flat', stopLossPct: 5, stopByMin: null } };
  const trader = { rules: () => R, order: async o => { orders.push(o); return { sent: true, filled: o.count }; } };
  const s = setup({ trader }); s.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '4.0000' }]; // 40¢ swing
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.4000' }; await s.live.tick();
  s.st.market = { ...s.st.market, yes_bid_dollars: '0.3700' }; s.clock.t += 3000; await s.live.tick();
  assert.equal(orders.length, 1, '40¢ → 37¢ is past the 5% swing stop');
  const o2 = []; const s2 = setup({ trader: { rules: () => R, order: async o => { o2.push(o); return { sent: true, filled: o.count }; } } });
  s2.st.positions = [{ ticker: 'KX-A', position_fp: '10.00', market_exposure_dollars: '9.0000' }]; // 90¢ favorite
  s2.st.market = { ...s2.st.market, yes_bid_dollars: '0.9000' }; await s2.live.tick();
  s2.st.market = { ...s2.st.market, yes_bid_dollars: '0.8600' }; s2.clock.t += 3000; await s2.live.tick();
  assert.equal(o2.length, 0, '90¢ → 86¢ is inside the 50% risk stop (85¢)');
});
