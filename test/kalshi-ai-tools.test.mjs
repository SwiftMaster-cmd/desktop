import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalAiTools, bookTools } from '../local-host/local-ai-tools.mjs';

test('owner Kalshi tools only issue fixed account GET reads, with no member or write tools', async () => {
  const calls = [], t = createLocalAiTools({ fetchImpl: async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify({ provider: 'kalshi', readOnly: true, connected: false, state: 'missing' })); } });
  await t.call('kalshi_status', {}); await t.call('kalshi_account', { mode: 'demo' });
  assert.deepEqual(calls.map(x => x.url), ['http://127.0.0.1:3000/local/kalshi/api/status?mode=live', 'http://127.0.0.1:3000/local/kalshi/api/snapshot?mode=demo']);
  assert.ok(calls.every(x => !x.options.method || x.options.method === 'GET'));
  assert.ok(calls.every(x => x.options.body === undefined));
  for (const args of [{ mode: 'other' }, { mode: 'live', method: 'POST' }, { path: '/portfolio/orders' }, { mode: 'demo&action=buy' }]) assert.match(await t.call('kalshi_account', args), /^Tool error:/);
  assert.equal(calls.length, 2);
  assert.deepEqual(t.names.filter(n => n.startsWith('kalshi_')).sort(), ['kalshi_account', 'kalshi_buy', 'kalshi_cancel', 'kalshi_live', 'kalshi_market', 'kalshi_rules', 'kalshi_sell', 'kalshi_status', 'kalshi_stop', 'kalshi_watch']);
  assert.ok(!bookTools('gabe').names.some(n => n.startsWith('kalshi_')));
});

test('owner Local AI Kalshi orders go only through the guarded kalshi CLI with validated args', async () => {
  const runs = [], t = createLocalAiTools({ runImpl: async (cmd, args) => { runs.push([cmd, args]); return { code: 0, out: '{"ok":true}', err: '' }; } });
  await t.call('kalshi_buy', { ticker: 'KX-T', outcome: 'no', count: 2, price: 0.41 });
  await t.call('kalshi_buy', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 0.5, confirm: true, rest: true });
  await t.call('kalshi_sell', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 0.5, confirm: true });
  await t.call('kalshi_cancel', { orderId: 'abc-1', ticker: 'KX-T' });
  await t.call('kalshi_stop', { stop: true });
  assert.ok(runs.every(([cmd]) => cmd.endsWith('/.local/bin/kalshi')));
  assert.deepEqual(runs[0][1], ['buy', 'KX-T', 'no', '2', '0.41', '--owner', '--by=local-ai']);
  assert.deepEqual(runs[1][1], ['buy', 'KX-T', 'yes', '1', '0.5', '--owner', '--by=local-ai', '--rest', '--confirm']);
  assert.deepEqual(runs[2][1], ['sell', 'KX-T', 'yes', '1', '0.5', '--owner', '--by=local-ai', '--confirm']);
  assert.deepEqual(runs[3][1], ['cancel', 'abc-1', 'KX-T', '--by=local-ai']);
  assert.deepEqual(runs[4][1], ['stop']);
  const n = runs.length;
  for (const [name, args] of [['kalshi_buy', { ticker: '--confirm', outcome: 'yes', count: 1, price: 0.5 }], ['kalshi_buy', { ticker: 'KX-T', outcome: 'maybe', count: 1, price: 0.5 }], ['kalshi_buy', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 2 }], ['kalshi_buy', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 0.5, confirm: 'yes' }], ['kalshi_buy', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 0.5, mode: 'demo' }], ['kalshi_sell', { ticker: 'KX-T', outcome: 'yes', count: 1, price: 0.5, rest: true }], ['kalshi_cancel', { orderId: 'a b', ticker: 'KX-T' }]])
    assert.match(await t.call(name, args), /^Tool error:/);
  assert.equal(runs.length, n);
  assert.ok(!bookTools('gabe').names.some(x => x.startsWith('kalshi_')));
});
