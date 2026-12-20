import test from 'node:test'; import assert from 'node:assert/strict';
import { openMarkets } from '../local-host/kalshi/hunt.mjs';
test('market scan retries a 429 page instead of cutting the list short', async () => {
  let calls = 0;
  const pages = [{ markets: [{ ticker: 'A' }], cursor: 'c1' }, { markets: [{ ticker: 'B' }], cursor: '' }];
  let served = 0;
  const fetchImpl = async () => { calls++; if (calls === 2) return { status: 429, json: async () => ({}) }; const p = pages[served++]; return { status: 200, json: async () => p }; };
  const list = await openMarkets({ fetchImpl });
  assert.deepEqual(list.map((m) => m.ticker), ['A', 'B']);
  assert.equal(calls, 3);
});
