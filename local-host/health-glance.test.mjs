import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/claude-terminal.mjs', import.meta.url), 'utf8');
const sheet = src.slice(src.indexOf("if (k === 'health') {"), src.indexOf("} else if (k === 'money') {"));

test('health overlay: bed countdown first, Sleep and Body cards that unfold, live tick, one kit.html piece', () => {
  assert.match(sheet, /id="hv-timer" style="font-size:52px/);
  assert.match(sheet, /card\('hv-s', 'Sleep · last night'/);
  assert.match(sheet, /card\('hv-b', 'Body · today'/);
  assert.match(sheet, /\.hv-m\{display:none/);
  assert.match(sheet, /Heart rate today/);
  assert.match(sheet, /Sleep owed this week/);
  assert.match(sheet, /setInterval\(tick, 15000\)/);
  assert.equal((sheet.match(/kit\.(stats|chart|progress)\(/g) ?? []).length, 0, 'no multi-piece layout that the fold would split');
});

test('sleep-plan items (caffeine, wind down, bedtime) live on the health glance, not Next up', () => {
  assert.match(src, /const HEALTH_ITEMS = new Set\(\['Last caffeine', 'Wind down', 'Bedtime'\]\)/);
  assert.match(src, /filter\(\(u\) => !HEALTH_ITEMS\.has\(u\.title\)\)/);
  assert.match(src, /hp\.push\(`Bed in \$\{hmin/);
});
