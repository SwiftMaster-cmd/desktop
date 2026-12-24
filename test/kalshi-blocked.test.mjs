import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { blockedPrefix, paperWatch, isBack, readBlocked } from '../local-host/kalshi/blocked.mjs';

test('DOGE is blocked by default on every account; other coins are not; the file can lift it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-'));
  assert.equal(blockedPrefix('KXDOGE15M-26DEC240045-45', home), 'KXDOGE'); assert.equal(blockedPrefix('KXBTC15M-x', home), null);
  fs.mkdirSync(path.join(home, '.local/share/kalshi-bot'), { recursive: true }); fs.writeFileSync(path.join(home, '.local/share/kalshi-bot/blocked.json'), '{"prefixes":{}}');
  assert.equal(blockedPrefix('KXDOGE15M-x', home), null); assert.deepEqual(readBlocked(home).prefixes, {});
});

test('paper watch replays the favorites rule 1-5 min before close (5 min before settlement) and judges the last 50', () => {
  const rec = (i, result) => ({ tk: `KXDOGE15M-${i}`, exp: 1e12 + i, result, p: [[12, 50, 52], [8, 78, 80], [7, 90, 92]] });
  const win = Array.from({ length: 50 }, (_, i) => rec(i, 'yes'));
  const w = paperWatch({ recs: win }); assert.equal(w.n, 50); assert.equal(w.wins, 50); assert.ok(w.cents > 15); assert.equal(isBack(w), true);
  const lose = paperWatch({ recs: [...win.slice(0, 40), ...Array.from({ length: 10 }, (_, i) => rec(100 + i, 'no'))] });
  assert.equal(isBack(lose), false);
  assert.equal(paperWatch({ recs: [{ tk: 'KXDOGE15M-z', exp: 1, result: 'yes', p: [[12, 80, 82]] }] }).n, 0, 'outside the window: no paper bet');
});
