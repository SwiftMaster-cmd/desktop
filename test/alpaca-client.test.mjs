import test from 'node:test';
import assert from 'node:assert/strict';
import { AlpacaClient, AlpacaError } from '../local-host/alpaca/client.mjs';

const credentials = { keyId: 'SYNTHETIC_KEY_123', secretKey: 'SYNTHETIC_SECRET_123' };
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

test('exact modes isolate paper and live broker hosts and never expose keys in serialization', async () => {
  for (const [mode, host] of [['paper', 'paper-api.alpaca.markets'], ['live', 'api.alpaca.markets']]) {
    let request;
    const c = new AlpacaClient({ ...credentials, mode, fetchImpl: async (url, options) => { request = { url, options }; return response({ status: 'ACTIVE' }); } });
    await c.account();
    assert.equal(new URL(request.url).host, host);
    assert.equal(request.options.method, 'GET');
    assert.equal(request.options.redirect, 'error');
    assert.equal(request.options.headers['APCA-API-KEY-ID'], credentials.keyId);
    assert.ok(!JSON.stringify(c).includes(credentials.secretKey));
  }
  for (const mode of [undefined, '', 'LIVE', 'production']) assert.throws(() => new AlpacaClient({ ...credentials, mode }), /exactly paper or live/);
});

test('read and request reject arbitrary origins, credentials, methods, paths and query injection before fetch', async () => {
  let calls = 0;
  const c = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async () => { calls++; return response({}); } });
  for (const path of ['https://attacker.example/account', '//attacker.example/account', '/account?redirect=https://attacker.example', '/account#bad', '/orders?limit=501', '/orders?status=all&status=open', '/account/activities?page_size=101', '/account/portfolio/history?period=99999D', '/assets/../account']) assert.throws(() => c.read(path));
  for (const url of ['https://attacker.example/v2/account', 'https://api.alpaca.markets/v2/account', 'https://x:secret@paper-api.alpaca.markets/v2/account', 'http://paper-api.alpaca.markets/v2/account', 'https://data.alpaca.markets/v2/stocks/VTI/quotes/latest?feed=sip']) await assert.rejects(c.request(url), AlpacaError);
  await assert.rejects(c.request('https://paper-api.alpaca.markets/v2/account', 'DELETE'), AlpacaError);
  assert.equal(calls, 0);
});

test('report history and activity pagination use only fixed, validated endpoints', async () => {
  const urls = [];
  const c = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async url => { urls.push(url); return response([]); } });
  await c.read('/account/portfolio/history?period=30D&timeframe=1D&cashflow_types=ALL');
  await c.read('/account/activities?after=2026-12-01T00%3A00%3A00Z&until=2026-12-11T21%3A00%3A00Z&page_size=100&direction=asc&page_token=20261211%3A%3Auuid-id');
  await c.read('/account/activities/FILL?page_size=100&direction=asc');
  await c.orders({ after: '2026-12-01T00:00:00Z', until: '2026-12-11T21:00:00Z', limit: 500, direction: 'desc' });
  assert.equal(urls.length, 4);
  assert.ok(urls.every(url => url.startsWith('https://paper-api.alpaca.markets/v2/')));
});

test('only identified finite day market equity payloads reach order POST', async () => {
  const calls = [];
  const c = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async (url, options) => { calls.push({ url, options }); return response({ id: 'synthetic' }); } });
  const payload = { symbol: 'VTI', side: 'buy', type: 'market', time_in_force: 'day', client_order_id: 'synthetic-order-1', notional: '10.29' };
  await c.submitOrder(payload);
  assert.equal(calls[0].url, 'https://paper-api.alpaca.markets/v2/orders');
  assert.deepEqual(JSON.parse(calls[0].options.body), payload);
  for (const changes of [{ notional: 'Infinity' }, { notional: '-1' }, { notional: 'NaN' }, { client_order_id: 'x'.repeat(49) }, { qty: '1' }, { side: 'sell' }, { type: 'limit' }, { extended_hours: true }]) assert.throws(() => c.submitOrder({ ...payload, ...changes }));
  assert.equal(calls.length, 1);
});

test('provider and transport errors are sanitized; only actual404 means absent order', async () => {
  for (const status of [401, 403, 429, 500]) {
    const c = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async () => response({ message: credentials.secretKey }, status) });
    await assert.rejects(c.orderByClientId('synthetic-id'), error => error.status === status && !error.message.includes(credentials.secretKey));
  }
  const missing = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async () => response({}, 404) });
  assert.equal(await missing.orderByClientId('synthetic-id'), null);
  const timeout = new AlpacaClient({ ...credentials, mode: 'paper', fetchImpl: async () => { throw new Error(credentials.secretKey); } });
  await assert.rejects(timeout.account(), error => error.code === 'uncertain-request' && !error.message.includes(credentials.secretKey));
});

test('the broker guard accepts night limit orders only in paper mode', async () => {
  const { AlpacaClient } = await import('../local-host/alpaca/client.mjs');
  const sent = [], fetchImpl = async (url, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; };
  const night = { symbol: 'VTI', side: 'buy', type: 'limit', time_in_force: 'day', extended_hours: true, limit_price: '101.00', client_order_id: 'desktop-abc', qty: '0.5' };
  const paper = new AlpacaClient({ mode: 'paper', keyId: 'PKTESTKEY1', secretKey: 'secretsecret', fetchImpl });
  await paper.submitOrder(night); assert.equal(sent.length, 1);
  await assert.rejects(async () => paper.submitOrder({ ...night, notional: '20', qty: undefined }), /Unsupported|night orders/);
  await assert.rejects(async () => paper.submitOrder({ ...night, extended_hours: false }), /night orders/);
  const live = new AlpacaClient({ mode: 'live', keyId: 'AKTESTKEY1', secretKey: 'secretsecret', fetchImpl });
  await assert.rejects(async () => live.submitOrder(night), /Unsupported order payload/);
  assert.equal(sent.length, 1);
});
