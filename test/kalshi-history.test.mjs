import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { worth, swingShape, appendRecords, groupOf, startRecorder, loadRecords } from '../local-host/kalshi/history.mjs';

const rec = (tk, result, ml, b, a) => ({ tk, result, exp: 0, p: [[ml + 2, b, a], [ml, b, a], [ml - 1, b, a]] });
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'khist-'));

test('groups: crypto coins, sports leagues', () => {
  assert.equal(groupOf('KXSOL15M-26DEC-15'), 'CRYPTO'); assert.equal(groupOf('KXNBAGAME-26DEC14WASBOS-BOS'), 'NBA'); assert.equal(groupOf('KXITFMATCH-X-Y'), 'ITF');
});

test('worth: similar spots that lost score negative, ones that won score positive; thin evidence stays near zero', () => {
  const h = home();
  appendRecords(Array.from({ length: 60 }, (_, i) => rec(`KXNBAGAME-L${i}-A`, 'no', 60, 58, 60)), h); // NBA 60¢ YES, ~60 min left: always lost
  appendRecords(Array.from({ length: 60 }, (_, i) => rec(`KXNHLGAME-W${i}-A`, 'yes', 60, 58, 60)), h); // NHL same spot: always won
  const nba = worth({ ticker: 'KXNBAGAME-NEW-A', side: 'yes', ask: 0.6, minutesLeft: 60, home: h });
  const nhl = worth({ ticker: 'KXNHLGAME-NEW-A', side: 'yes', ask: 0.6, minutesLeft: 60, home: h });
  assert.ok(nba.cents < -30, `nba ${nba.cents}`); assert.ok(nhl.cents > 20, `nhl ${nhl.cents}`); assert.equal(nba.n[2], 60);
  const thin = home(); appendRecords([rec('KXUFCFIGHT-A-B', 'no', 60, 58, 60)], thin);
  assert.ok(Math.abs(worth({ ticker: 'KXUFCFIGHT-C-D', side: 'yes', ask: 0.6, minutesLeft: 60, home: thin }).cents) < 5);
});

test('swing shape: still, moderate, wide', () => {
  assert.equal(swingShape([[10, 30, 32], [9, 30, 32], [8, 31, 33]]), 0);
  assert.equal(swingShape([[10, 30, 32], [9, 40, 42], [8, 33, 35], [7, 45, 47]]), 1);
  assert.equal(swingShape([[10, 10, 12], [9, 50, 52], [8, 30, 32]]), 2);
});

test('recorder follows a live market and stores it with its result once settled', async () => {
  const h = home(); let t = Date.parse('2026-12-15T00:00:00Z'), status = 'active', result = '';
  const m = () => ({ ticker: 'KXNBAGAME-R-A', status, result, yes_bid_dollars: '0.4000', yes_ask_dollars: '0.4200', volume_24h_fp: '5000', expected_expiration_time: new Date(Date.parse('2026-12-15T02:00:00Z')).toISOString() });
  const fetchImpl = async u => ({ json: async () => u.includes('/markets?limit=') ? { markets: [m()] } : u.includes('tickers=') ? { markets: [m()] } : { market: m() } });
  const r = startRecorder({ home: h, fetchImpl, now: () => t, everyMs: 1e9 }); r.stop();
  for (let i = 0; i < 4; i++) { await r.tick(); t += 60_000; }
  assert.equal(r.state().live['KXNBAGAME-R-A'].p.length, 4);
  status = 'finalized'; result = 'yes'; await r.tick(); await r.tick(); await r.tick(); await r.tick();
  const recs = loadRecords(h); assert.equal(recs.length, 1); assert.equal(recs[0].result, 'yes'); assert.equal(recs[0].p.length, 4);
});
