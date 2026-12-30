import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFortniteLog, diff } from './fortnite-log.mjs';

const S = (matches, kills, wins = 0, time = 0, rank_text = 'BRONZE I') => ({ stats: { matches, kills, wins, time, rank_text } });

test('diff: per-mode growth and loss with kills per match against the earlier average', () => {
  const a = { br: { matches: 10, kills: 30, wins: 0, time: 80, rank: 'BRONZE I' }, reload: { matches: 0, kills: 0, wins: 0, time: 0, rank: '' } };
  const up = diff(a, { br: { matches: 12, kills: 40, wins: 1, time: 100, rank: 'BRONZE I' }, reload: a.reload });
  assert.deepEqual(up.modes, { br: { matches: 2, kills: 10, wins: 1, time: 20, kpm: 5, kpmBefore: 3, trend: 'up' } });
  assert.equal(diff(a, { br: { ...a.br, matches: 12, kills: 31 }, reload: a.reload }).modes.br.trend, 'down');
  assert.equal(diff(a, a).changed, false);
  assert.equal(diff(a, { br: { ...a.br, matches: 1 }, reload: a.reload }).modes.br.trend, 'reset');
});

test('tick: reads only after Switch Fortnite time rises, keeps retrying while the site lags, logs time-stamped changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fn-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let sw = 100, clock = Date.parse('2026-12-30T22:00:00Z'), site = { br: S(11, 33, 0, 91) }, reads = 0;
  const fl = createFortniteLog({ dataDir: dir, switchMinutes: () => sw, now: () => clock,
    browse: async (url) => { reads++; const m = /stats\/([\w-]+)\?/.exec(url)[1]; return site[m] ?? S(0, 0); } });
  assert.equal((await fl.tick()).logged, true); // first snapshot
  const r0 = reads; clock += 5 * 60e3;
  assert.equal((await fl.tick()).skipped, 'no new play'); assert.equal(reads, r0); // no new Switch time: no browsing
  sw = 140; clock += 5 * 60e3;
  assert.equal((await fl.tick()).logged, false); // Switch rose but fortnite.gg hasn't updated yet
  clock += 5 * 60e3; assert.equal((await fl.tick()).skipped, 'no new play'); // retry waits 15 min
  site = { br: S(14, 45, 1, 120) }; clock += 11 * 60e3;
  const r = await fl.tick(); assert.equal(r.logged, true);
  assert.deepEqual(r.entry.delta, { br: { matches: 3, kills: 12, wins: 1, time: 29, kpm: 4, kpmBefore: 3, trend: 'up' } });
  assert.equal(r.entry.switchMin, 140); assert.equal(r.entry.at, new Date(clock).toISOString());
  clock += 20 * 60e3; assert.equal((await fl.tick()).skipped, 'no new play'); // stops retrying once the change is logged
  assert.equal((await fl.entries()).length, 2);
});
