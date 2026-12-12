import test from 'node:test';
import assert from 'node:assert/strict';
import { WebullClient, WebullApiError, webullSignature } from '../local-host/webull/client.mjs';

const order = overrides => ({ client_order_id: 'webull-stable-1', combo_type: 'NORMAL', instrument_type: 'EQUITY', market: 'US',
  symbol: 'AAPL', side: 'BUY', order_type: 'LIMIT', time_in_force: 'DAY', support_trading_session: 'CORE', entrust_type: 'QTY',
  quantity: '1', limit_price: '50.00', ...overrides });
const fixture = ({ mode = 'paper', response = {}, status = 200, accessToken, fetchImpl } = {}) => {
  const calls = [];
  const client = new WebullClient({ mode, appKey: 'private-key', appSecret: 'private-secret', accessToken, pacing: false,
    now: () => Date.parse('2026-12-11T15:00:00.999Z'), nonce: () => 'fixed-test-nonce',
    fetchImpl: fetchImpl ?? (async (url, options) => { calls.push({ url, ...options }); return new Response(JSON.stringify(response), { status }); }) });
  return { client, calls };
};

test('signature matches the official HMAC-SHA256 worked vector', () => {
  assert.equal(webullSignature({ path: '/trade/place_order', query: { a1: 'webull', a2: 123, a3: 'xxx', q1: 'yyy' },
    body: '{"k1":123,"k2":"this is the api request body","k3":true,"k4":{"foo":[1,2]}}',
    appKey: '776da210ab4a452795d74e726ebd74b6', appSecret: '0f50a2e853334a9aae1a783bee120c1f', host: 'api.webull.com',
    timestamp: '2022-01-04T03:55:31Z', nonce: '48ef5afed43d4d91ae514aaeafbc29ba' }), 'WmKFpDtQMSUhCYjmgA66EX5dQo+pS4qOwu3Kl0tb6KU=');
});

test('fixed environment host, signed UTC headers and no secret header or redirects', async () => {
  const { client, calls } = fixture({ accessToken: 'private-token', response: [{ account_id: 'acc1' }] });
  assert.deepEqual(await client.accounts(), [{ account_id: 'acc1' }]);
  assert.equal(calls[0].url, 'https://api.sandbox.webull.com/trading/accounts/list');
  assert.equal(calls[0].headers['x-timestamp'], '2026-12-11T15:00:00Z');
  assert.equal(calls[0].headers['x-access-token'], 'private-token');
  assert.equal(calls[0].headers['x-app-secret'], undefined);
  assert.equal(calls[0].headers['x-version'], 'v3');
  assert.equal(calls[0].redirect, 'error');
  assert.ok(calls[0].signal instanceof AbortSignal);
  const live = fixture({ mode: 'live' }); await live.client.accounts();
  assert.equal(new URL(live.calls[0].url).hostname, 'api.webull.com');
  assert.throws(() => new WebullClient({ mode: 'https://attacker.example', appKey: 'a', appSecret: 'b' }), /mode/);
  assert.equal(client.request, undefined);
});

test('account, query, detail and activity methods match current v3 paths and preserve raw pages', async () => {
  const raw = { data: [{ orders: [] }], pagination_key: 'next-cursor==' }, { client, calls } = fixture({ response: raw });
  assert.deepEqual(await client.balance('acc1'), raw); await client.positions('acc1');
  await client.openOrders('acc1', { pagination_key: 'cursor+&=' });
  await client.orderHistory('acc1', { start_time: '2026-12-01T00:00:00.000Z', end_time: '2026-12-11T15:00:00.000Z', pagination_key: 'x' });
  await client.orderDetail('acc1', 'stable1'); await client.cashActivities('acc1', { activity_types: 'TRADE', start_time: '2026-12-01T00:00:00Z' });
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ['/trading/assets/balances/get', '/trading/assets/positions/list',
    '/trading/orders/open-orders/list', '/trading/orders/historical-orders/list', '/trading/orders/get', '/trading/activities/cash-activities/list']);
  assert.equal(new URL(calls[2].url).searchParams.get('pagination_key'), 'cursor+&=');
  assert.equal(new URL(calls[4].url).searchParams.get('client_order_id'), 'stable1');
  assert.throws(() => client.balance('https://evil.example'), /identifier/);
  assert.throws(() => client.openOrders('acc1', { host: 'evil.example' }), /Unsupported/);
  assert.throws(() => client.orderHistory('acc1', { start_time: 'invalid' }), /UTC/);
  assert.throws(() => client.orderDetail('acc1', 'x'.repeat(33)), /32/);
});

test('instrument and bid/ask quote APIs validate symbols and encode allowlisted queries', async () => {
  const { client, calls } = fixture(); await client.instruments(['AAPL', 'BRK.B']); await client.quote('VOO', 'US_ETF');
  assert.equal(new URL(calls[0].url).pathname, '/trading/instruments/stocks/profiles/list');
  assert.equal(new URL(calls[0].url).searchParams.get('symbols'), 'AAPL,BRK.B');
  assert.equal(new URL(calls[1].url).pathname, '/market-data/stocks/depths/list');
  assert.equal(new URL(calls[1].url).searchParams.get('depth'), '1');
  assert.throws(() => client.quote('AAPL/../'), /symbol/);
  assert.throws(() => client.quote('AAPL', 'US_OPTION'), /category/);
});

test('single ordinary equity order and preview share the exact signed payload', async () => {
  const { client, calls } = fixture({ response: { client_order_id: 'webull-stable-1', order_id: 'broker1' } });
  await client.previewOrder('acc1', order()); await client.submitOrder('acc1', order());
  assert.equal(calls[0].url, 'https://api.sandbox.webull.com/trading/orders/preview');
  assert.equal(calls[1].url, 'https://api.sandbox.webull.com/trading/orders/place');
  assert.deepEqual(JSON.parse(calls[1].body), { account_id: 'acc1', new_orders: [order()] });
  assert.equal(calls[1].headers['x-signature'], webullSignature({ path: '/trading/orders/place', query: {}, body: calls[1].body,
    appKey: 'private-key', appSecret: 'private-secret', host: 'api.sandbox.webull.com', timestamp: '2026-12-11T15:00:00Z', nonce: 'fixed-test-nonce' }));
});

test('malformed, negative, derivative, short, combo and extended orders never reach transport', () => {
  const { client, calls } = fixture();
  for (const overrides of [{ quantity: '0' }, { quantity: '-1' }, { quantity: 'NaN' }, { quantity: 'Infinity' }, { quantity: '1e99' },
    { limit_price: '0' }, { instrument_type: 'OPTION' }, { side: 'SHORT' }, { combo_type: 'MASTER' }, { market: 'HK' },
    { support_trading_session: 'ALL_DAY' }, { time_in_force: 'GTC' }, { client_order_id: 'x'.repeat(33) },
    { arbitrary: true }, { legs: [] }, { total_cash_amount: '10' }]) {
    assert.throws(() => client.submitOrder('acc1', order(overrides)));
  }
  assert.equal(calls.length, 0);
});

test('cash amount supported only for positive MARKET buys; preview refuses undocumented amount payload', async () => {
  const { client, calls } = fixture();
  const value = order({ entrust_type: 'AMOUNT', total_cash_amount: '25.50', quantity: undefined, order_type: 'MARKET', limit_price: undefined });
  await client.submitOrder('acc1', value);
  assert.equal(JSON.parse(calls[0].body).new_orders[0].total_cash_amount, '25.50');
  assert.throws(() => client.previewOrder('acc1', value), /cannot be previewed/);
  assert.throws(() => client.submitOrder('acc1', { ...value, side: 'SELL' }));
});

test('token operations are explicit and never called as an account-read side effect', async () => {
  const { client, calls } = fixture({ accessToken: 'private-token' });
  await client.accounts(); assert.equal(calls.length, 1);
  await client.createToken(); await client.checkToken();
  assert.equal(new URL(calls[1].url).pathname, '/auth/tokens/create'); assert.equal(calls[1].body, undefined);
  assert.equal(new URL(calls[2].url).pathname, '/auth/tokens/check'); assert.deepEqual(JSON.parse(calls[2].body), { token: 'private-token' });
});

test('HTTP business errors retain only safe codes and never expose echoed credentials', async () => {
  const { client } = fixture({ status: 417, response: { error_code: 'INVALID_PARAMETER', message: 'private-key private-secret private-token' } });
  await assert.rejects(client.accounts(), error => error instanceof WebullApiError && error.status === 417 && error.providerCode === 'INVALID_PARAMETER'
    && !/private/.test(error.message) && error.ambiguous === false);
  const bad = fixture({ response: { error_code: 'UNAUTHORIZED', message: 'private-secret' } });
  await assert.rejects(bad.client.accounts(), /rejected/);
});

test('unknown acceptance and server failures remain ambiguous; no automatic retry', async () => {
  let count = 0;
  const client = fixture({ fetchImpl: async () => { count++; throw Error('private-secret'); } }).client;
  await assert.rejects(client.submitOrder('acc1', order()), error => error.ambiguous === true && !/private/.test(error.message));
  assert.equal(count, 1);
  const failed = fixture({ status: 503, response: { error_code: 'SYSTEM_ERROR', message: 'private-key' } });
  await assert.rejects(failed.client.submitOrder('acc1', order()), error => error.ambiguous === true && error.status === 503);
  const malformed = fixture({ fetchImpl: async () => new Response('not json', { status: 200 }) });
  await assert.rejects(malformed.client.submitOrder('acc1', order()), error => error.ambiguous === true);
});

test('per-endpoint live pacing shares queues across clients without retrying requests', async () => {
  let at = Date.parse('2026-12-11T15:00:00Z'); const waits = [], starts = [];
  const make = () => new WebullClient({ mode: 'live', appKey: 'pacing-fixture', appSecret: 'secret', now: () => at,
    sleep: async ms => { waits.push(ms); at += ms; }, fetchImpl: async url => { starts.push([new URL(url).pathname, at]); return new Response('[]'); } });
  await make().accounts(); await make().accounts(); await make().balance('acc1'); await make().balance('acc1');
  assert.deepEqual(waits, [3100, 1100]);
  assert.equal(starts.length, 4);
});
