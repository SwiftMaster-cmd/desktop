import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, chmod, readFile, stat, writeFile, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKalshiConnection } from '../local-host/kalshi/connection.mjs';

const key = () => ({ keyId: randomUUID(), privateKeyPem: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
const empty = { positions: { market_positions: [], event_positions: [], cursor: '' }, fills: { fills: [], cursor: '' }, settlements: { settlements: [], cursor: '' }, orders: { orders: [], cursor: '' } };
const balance = { balance: 12345, balance_dollars: '123.4500', portfolio_value: 500, portfolio_value_dollars: '5.0000', updated_ts: 1797138000 };
async function setup(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'kalshi-connection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const calls = [];
  const creds = key();
  let scopes = ['read', 'write'];
  let rejected = false;
  const fetchImpl = async (url, request) => {
    calls.push({ url, ...request });
    if (rejected) return new Response(JSON.stringify({ message: creds.privateKeyPem, error: { code: creds.keyId } }), { status: 401 });
    const endpoint = new URL(url).pathname.split('/').at(-1);
    const value = endpoint === 'api_keys' ? { api_keys: [{ api_key_id: creds.keyId, scopes, key_type: 'ed25519' }] }
      : endpoint === 'balance' ? balance : empty[endpoint];
    return new Response(JSON.stringify(value), { status: 200 });
  };
  const connection = createKalshiConnection({ home, now: () => 1797138000000, fetchImpl: options.fetchImpl ?? fetchImpl });
  return { home, calls, creds, connection, setScopes: value => { scopes = value; }, rejectProvider: () => { rejected = true; } };
}

test('missing credentials are explicit, mode specific and do not call the provider', async t => {
  const { connection, calls } = await setup(t);
  const live = await connection.status('live');
  const demo = await connection.snapshot('demo');
  assert.equal(live.state, 'missing');
  assert.equal(live.connected, false);
  assert.equal(live.configured, false);
  assert.equal(demo.mode, 'demo');
  assert.equal(demo.state, 'missing');
  assert.equal(calls.length, 0);
  assert.equal(typeof live.version, 'string');
});

test('save verifies access, keeps provider write permission and stores private mode-specific credentials', async t => {
  const { connection, calls, creds, home } = await setup(t);
  const { version } = await connection.status('live');
  const saved = await connection.save({ mode: 'live', ...creds, version });
  assert.equal(saved.connected, true);
  assert.equal(saved.readOnly, true);
  assert.equal(saved.permissions.providerReadOnly, false);
  const credentialsFile = join(home, 'Vault', 'kalshi-readonly-live.json');
  assert.equal((await stat(credentialsFile)).mode & 0o777, 0o600);
  assert.equal((await stat(join(home, 'Vault'))).mode & 0o077, 0);
  assert.equal(JSON.parse(await readFile(credentialsFile, 'utf8')).keyId, creds.keyId);
  assert.equal(calls.every(call => call.method === 'GET' && call.redirect === 'error' && call.body === undefined), true);
  assert.equal(calls.some(call => new URL(call.url).pathname.endsWith('/api_keys')), true);
  assert.equal(calls.some(call => new URL(call.url).pathname.endsWith('/portfolio/balance')), true);
  const serialized = JSON.stringify(saved);
  assert.equal(serialized.includes(creds.keyId), false);
  assert.equal(serialized.includes(creds.privateKeyPem), false);
  assert.equal(serialized.includes(home), false);
  assert.equal((await connection.status('demo')).state, 'missing');
});

test('snapshot retains explicit fixed-point units and reports recent, bounded coverage', async t => {
  const { connection, creds } = await setup(t);
  const { version } = await connection.status();
  await connection.save({ mode: 'live', ...creds, version });
  const data = await connection.snapshot();
  assert.equal(data.connected, true);
  assert.equal(data.account.balanceUSD, 123.45);
  assert.equal(data.account.portfolioValueUSD, 5);
  assert.equal(data.balance.balance_dollars, '123.4500');
  assert.equal(data.balance.portfolio_value_dollars, '5.0000');
  assert.equal(data.balance.balance, 12345);
  assert.deepEqual(data.positions.rows, []);
  assert.deepEqual(data.fills.rows, []);
  assert.deepEqual(data.settlements.rows, []);
  assert.deepEqual(data.orders.rows, []);
  assert.ok(data.coverage);
  assert.ok(data.account.providerUpdatedAt);
  assert.equal('profit' in data, false);
});

test('failed verification and stale versions preserve the existing credential file', async t => {
  const { connection, creds, home, rejectProvider } = await setup(t);
  const old = await connection.status();
  const saved = await connection.save({ mode: 'live', ...creds, version: old.version });
  const file = join(home, 'Vault', 'kalshi-readonly-live.json');
  const initial = await readFile(file, 'utf8');
  await assert.rejects(connection.save({ mode: 'live', ...creds, version: old.version }));
  assert.equal(await readFile(file, 'utf8'), initial);
  rejectProvider();
  await assert.rejects(connection.save({ mode: 'live', ...creds, version: saved.version }));
  assert.equal(await readFile(file, 'utf8'), initial);
  const state = await connection.status();
  assert.equal(state.state, 'rejected');
  assert.equal(JSON.stringify(state).includes(creds.privateKeyPem), false);
  assert.equal(JSON.stringify(state).includes(creds.keyId), false);
});

test('a scope with no account read permission is rejected without persisting', async t => {
  const { connection, creds, home, setScopes } = await setup(t);
  setScopes(['write']);
  const { version } = await connection.status();
  await assert.rejects(connection.save({ mode: 'live', ...creds, version }));
  await assert.rejects(stat(join(home, 'Vault', 'kalshi-readonly-live.json')), { code: 'ENOENT' });
});

test('unsafe credential permissions and symlink/hardlink files fail closed without provider access', async t => {
  for (const kind of ['permissions', 'symlink', 'hardlink']) {
    const { connection, home, creds, calls } = await setup(t);
    const vault = join(home, 'Vault');
    await mkdir(vault, { mode: 0o700 });
    const file = join(vault, 'kalshi-readonly-live.json');
    const other = join(home, 'fixture.json');
    await writeFile(other, JSON.stringify({ mode: 'live', ...creds }), { mode: 0o600 });
    if (kind === 'symlink') await symlink(other, file);
    else if (kind === 'hardlink') await link(other, file);
    else { await writeFile(file, await readFile(other), { mode: 0o600 }); await chmod(file, 0o644); }
    let failure;
    try { await connection.status(); } catch (error) { failure = error; }
    assert.ok(failure, kind);
    assert.equal(calls.length, 0, kind);
    assert.equal(String(failure).includes(home), false, kind);
  }
});

test('concurrent compare-and-swap saves permit exactly one new version', async t => {
  const { connection, creds, home } = await setup(t);
  const { version } = await connection.status();
  const results = await Promise.allSettled([
    connection.save({ mode: 'live', ...creds, version }),
    connection.save({ mode: 'live', ...creds, version }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await stat(join(home, 'Vault', 'kalshi-readonly-live.json'))).mode & 0o777, 0o600);
});

test('pagination is bounded and unavailable activity is distinct from an empty collection', async t => {
  let fillCalls = 0;
  const { connection, creds } = await setup(t, { fetchImpl: async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const keyId = new Headers(request.headers).get('KALSHI-ACCESS-KEY');
    if (name === 'api_keys') return Response.json({ api_keys: [{ api_key_id: keyId, scopes: ['read', 'write'] }] });
    if (name === 'balance') return Response.json(balance);
    if (name === 'fills') return Response.json({ fills: [{ ticker: 'EXAMPLE', count_fp: '1.00', yes_price_dollars: '0.4500' }], cursor: 'page' + (++fillCalls) });
    if (name === 'orders') return new Response('provider internal error', { status: 503 });
    return Response.json(empty[name]);
  } });
  await connection.save({ mode: 'live', ...creds, version: (await connection.status()).version });
  const result = await connection.snapshot();
  assert.equal(fillCalls, 3);
  assert.equal(result.fills.complete, false);
  assert.equal(result.fills.pages, 3);
  assert.equal(result.fills.rows.length, 3);
  assert.equal(result.fills.rows[0].yes_price_dollars, '0.4500');
  assert.equal(result.orders.complete, false);
  assert.ok(result.orders.notice);
  assert.equal(result.settlements.complete, true);
  assert.match(result.historyNotice, /not a complete lifetime history/i);
});

test('positions use event pagination and may contain more market rows than the event page limit', async t => {
  const { connection, creds } = await setup(t, { fetchImpl: async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const keyId = new Headers(request.headers).get('KALSHI-ACCESS-KEY');
    if (name === 'api_keys') return Response.json({ api_keys: [{ api_key_id: keyId, scopes: ['read'] }] });
    if (name === 'balance') return Response.json(balance);
    if (name === 'positions') return Response.json({ market_positions: Array.from({ length: 101 }, (_, i) => ({ ticker: 'EXAMPLE-' + i, position_fp: '1.00' })), event_positions: [{ event_ticker: 'EXAMPLE' }], cursor: '' });
    return Response.json(empty[name]);
  } });
  await connection.save({ mode: 'live', ...creds, version: (await connection.status()).version });
  const result = await connection.snapshot();
  assert.equal(result.positions.complete, true);
  assert.equal(result.positions.rows.length, 101);
});

test('provider success bodies cannot echo credentials through arbitrary account fields', async t => {
  let privateValue;
  const { connection, creds } = await setup(t, { fetchImpl: async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const keyId = new Headers(request.headers).get('KALSHI-ACCESS-KEY');
    if (name === 'api_keys') return Response.json({ api_keys: [{ api_key_id: keyId, scopes: ['read'] }], privateKeyPem: privateValue });
    if (name === 'balance') return Response.json({ ...balance, secret: privateValue });
    if (name === 'fills') return Response.json({ fills: [{ ticker: keyId, count_fp: '1.00', privateKeyPem: privateValue }], cursor: '' });
    return Response.json(empty[name]);
  } });
  privateValue = creds.privateKeyPem;
  const saved = await connection.save({ mode: 'live', ...creds, version: (await connection.status()).version });
  const result = await connection.snapshot();
  for (const value of [saved, result]) {
    assert.equal(JSON.stringify(value).includes(creds.keyId), false);
    assert.equal(JSON.stringify(value).includes(creds.privateKeyPem), false);
  }
});

test('a repeated cursor stops reads and marks the collection incomplete', async t => {
  let reads = 0;
  const { connection, creds } = await setup(t, { fetchImpl: async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const keyId = new Headers(request.headers).get('KALSHI-ACCESS-KEY');
    if (name === 'api_keys') return Response.json({ api_keys: [{ api_key_id: keyId, scopes: ['read'] }] });
    if (name === 'balance') return Response.json(balance);
    if (name === 'fills') { reads++; return Response.json({ fills: [], cursor: 'repeat' }); }
    if (name === 'orders') return Response.json({ cursor: '' });
    return Response.json(empty[name]);
  } });
  await connection.save({ mode: 'live', ...creds, version: (await connection.status()).version });
  const result = await connection.snapshot();
  assert.equal(reads, 2);
  assert.equal(result.fills.complete, false);
  assert.ok(result.fills.notice);
  assert.equal(result.orders.complete, false);
  assert.ok(result.orders.notice);
});

test('incomplete account values cannot become an invented zero balance or verified connection', async t => {
  const { connection, creds, home } = await setup(t, { fetchImpl: async (url, request) => {
    const name = new URL(url).pathname.split('/').at(-1);
    const keyId = new Headers(request.headers).get('KALSHI-ACCESS-KEY');
    if (name === 'api_keys') return Response.json({ api_keys: [{ api_key_id: keyId, scopes: ['read'] }] });
    return Response.json({ balance: 0, balance_dollars: '0.0000' });
  } });
  await assert.rejects(connection.save({ mode: 'live', ...creds, version: (await connection.status()).version }));
  await assert.rejects(stat(join(home, 'Vault', 'kalshi-readonly-live.json')), { code: 'ENOENT' });
});
