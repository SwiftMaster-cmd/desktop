import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSwing, swingOwned, swingOwnedFile } from '../local-host/kalshi/swing.mjs';

const START = Date.parse('2026-12-14T06:15:00Z');
const CURRENT = 'KXETH15M-CURRENT';
const CLOSE = new Date(START + 15 * 60_000).toISOString();
const EXPIRED = new Date(START - 15 * 60_000).toISOString();
const position = extra => ({ side: 'no', count: 1, entry: 0.25, peak: 0.25, at: START - 60_000, ...extra });
// A valid entry setup under trend-following rules: the side is gaining with proven ups, then a pullback that turns up.
const DIP = [0.13, 0.13, 0.14, 0.13, 0.14, 0.14, 0.18, 0.15, 0.19, 0.16, 0.21, 0.18, 0.24, 0.27, 0.31, 0.29, 0.27, 0.26, 0.26, 0.265, 0.27];

function rig(t, { open = {}, extraMarkets = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swing-expiry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, 'data'), home = path.join(dir, 'home');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.dirname(swingOwnedFile(home)), { recursive: true });
  const stateFile = path.join(dataDir, 'kalshi-swing.json');
  const originalStats = { trades: 7, pnl: 1.23 };
  fs.writeFileSync(stateFile, JSON.stringify({ open, cooldown: {}, stats: originalStats }));
  fs.writeFileSync(swingOwnedFile(home), JSON.stringify({ tickers: Object.keys(open) }));
  let now = START, noMid = 0.30, batch = null;
  const market = () => ({ ticker: CURRENT, status: 'active', close_time: CLOSE,
    yes_bid_dollars: (1 - noMid - 0.005).toFixed(4), yes_ask_dollars: (1 - noMid + 0.005).toFixed(4),
    no_bid_dollars: (noMid - 0.005).toFixed(4), no_ask_dollars: (noMid + 0.005).toFixed(4) });
  const orders = [];
  const trader = {
    rules: () => ({ swing: true, maxTotalPct: 40, swingTradePct: 20 }),
    deployed: async () => ({ valueUSD: 50, inPlayUSD: 0 }),
    order: async order => { orders.push(order); return { sent: true, filled: order.count }; },
  };
  const fetchImpl = async url => {
    const q = new URL(url).searchParams;
    if (q.has('series_ticker')) return { ok: true, json: async () => ({ markets: q.get('series_ticker') === 'KXETH15M' ? [market()] : [] }) };
    return batch ? batch() : { ok: true, json: async () => ({ markets: [...extraMarkets, market()] }) };
  };
  const swing = createSwing({ trader, dataDir, home, fetchImpl, now: () => now, sleep: async () => {} });
  return { swing, orders, home, stateFile, originalStats,
    setBatch(fn) { batch = fn; },
    advance(ms) { now += ms; },
    async dip() { for (const price of DIP) { noMid = price; await swing.step(); now += 3_000; } },
    files() { return [stateFile, swingOwnedFile(home)].map(file => ({ content: fs.readFileSync(file, 'utf8'), mtime: fs.statSync(file).mtimeMs })); },
  };
}

test('three finalized NO ghosts release directional slots before a valid NO entry', async t => {
  const tickers = ['KXHYPE15M-OLD', 'KXSOL15M-OLD', 'KXBTC15M-OLD'];
  const open = Object.fromEntries(tickers.map(ticker => [ticker, position()]));
  const r = rig(t, { open, extraMarkets: tickers.map(ticker => ({ ticker, status: 'finalized', close_time: EXPIRED })) });
  await r.dip();
  assert.deepEqual(r.orders.map(o => [o.action, o.ticker, o.outcome]), [['buy', CURRENT, 'no']]);
  assert.deepEqual(Object.keys(r.swing.state().open), [CURRENT]);
  assert.equal(r.swing.state().open[CURRENT].closeTime, CLOSE);
  assert.deepEqual(swingOwned(r.home), new Set([CURRENT]));
  assert.deepEqual(r.swing.state().stats, r.originalStats, 'retiring bookkeeping is not a realized profit or a sale');
});

test('terminal statuses retire positions without quotes or close metadata', async t => {
  const statuses = ['determined', 'finalized', 'settled'];
  const open = Object.fromEntries(statuses.map(status => [status, position()]));
  const r = rig(t, { open, extraMarkets: statuses.map(status => ({ ticker: status, status })) });
  assert.equal(await r.swing.step(), 'ok');
  assert.deepEqual(r.swing.state().open, {});
  assert.deepEqual(swingOwned(r.home), new Set());
  assert.deepEqual(r.orders, []);
});

test('confirmed past close retires a record before active/quote validation', async t => {
  const r = rig(t, { open: { OLD: position() }, extraMarkets: [{ ticker: 'OLD', status: 'active', close_time: EXPIRED }] });
  await r.swing.step();
  assert.deepEqual(r.swing.state().open, {});
  assert.deepEqual(r.orders, []);
});

test('saved expiry retires an omitted market but missing metadata alone does not', async t => {
  const r = rig(t, { open: { EXPIRED: position({ closeTime: EXPIRED }), UNKNOWN: position(), INVALID: position({ closeTime: 'bad-date' }) } });
  await r.swing.step();
  assert.deepEqual(Object.keys(r.swing.state().open).sort(), ['INVALID', 'UNKNOWN']);
  assert.deepEqual(swingOwned(r.home), new Set(['UNKNOWN', 'INVALID']));
  assert.deepEqual(r.orders, []);
});

test('active or unverified positions remain counted; latest future close wins over old cached expiry', async t => {
  const open = {
    ACTIVE: position({ closeTime: EXPIRED }), UNKNOWN: position(),
    INVALID: position({ closeTime: EXPIRED }), NUMERIC: position({ closeTime: START - 1 }),
  };
  const r = rig(t, { open, extraMarkets: [
    { ticker: 'ACTIVE', status: 'active', close_time: CLOSE },
    { ticker: 'UNKNOWN', status: 'closed' },
    { ticker: 'INVALID', status: 'active', close_time: 'bad-date' },
  ] });
  await r.dip();
  assert.deepEqual(Object.keys(r.swing.state().open).sort(), Object.keys(open).sort());
  assert.equal(r.swing.state().open.ACTIVE.closeTime, CLOSE);
  assert.deepEqual(r.orders, [], 'unverified NO positions still enforce the same-direction limit');
});

test('a close learned before quotes are available supports later omitted-market cleanup', async t => {
  const r = rig(t, { open: { FUTURE: position() }, extraMarkets: [{ ticker: 'FUTURE', status: 'active', close_time: CLOSE }] });
  await r.swing.step();
  assert.equal(r.swing.state().open.FUTURE.closeTime, CLOSE);
  r.setBatch(() => ({ ok: true, json: async () => ({ markets: [] }) }));
  r.advance(15 * 60_000 + 1);
  assert.equal(await r.swing.step(), 'ok');
  assert.deepEqual(r.swing.state().open, {});
  assert.deepEqual(r.orders, []);
});

for (const [name, response] of [
  ['network failure', () => { throw new Error('offline'); }],
  ['HTTP error', () => ({ ok: false, status: 503, json: async () => ({ markets: [] }) })],
  ['missing markets', () => ({ ok: true, json: async () => ({ error: 'unavailable' }) })],
  ['malformed markets', () => ({ ok: true, json: async () => ({ markets: [null] }) })],
]) test(`${name} leaves persisted positions and ownership untouched and sends no orders`, async t => {
  const r = rig(t, { open: { EXPIRED: position({ closeTime: EXPIRED }) } });
  const before = r.files(); r.setBatch(response);
  assert.equal(await r.swing.step(), 'read-failed');
  assert.deepEqual(r.files(), before);
  assert.deepEqual(r.orders, []);
});
