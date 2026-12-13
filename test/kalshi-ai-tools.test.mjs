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
  assert.deepEqual(t.names.filter(n => n.startsWith('kalshi_')), ['kalshi_status', 'kalshi_account']);
  assert.ok(!bookTools('gabe').names.some(n => n.startsWith('kalshi_')));
});
