import test from 'node:test';
import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { KalshiReadClient } from '../local-host/kalshi/client.mjs';

const currentTime = 1797138000000;
function fixture({ algorithm = 'ed25519', mode = 'live', fetchImpl } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync(algorithm, algorithm === 'rsa' ? { modulusLength: 2048 } : {});
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyId = randomUUID();
  const calls = [];
  const client = new KalshiReadClient({ mode, keyId, privateKeyPem, now: () => currentTime,
    fetchImpl: fetchImpl ?? (async (url, request) => { calls.push({ url, ...request }); return new Response(JSON.stringify({ balance: 10 }), { status: 200 }); }) });
  return { client, calls, privateKeyPem, publicKey, keyId };
}

for (const algorithm of ['ed25519', 'rsa']) {
  test(`${algorithm} signs exactly timestamp + GET + path, excluding query`, async () => {
    const { client, calls, publicKey, keyId, privateKeyPem } = fixture({ algorithm });
    await client.read('/portfolio/orders?limit=5&subaccount=0');
    assert.equal(calls.length, 1);
    const request = calls[0];
    assert.equal(request.url, 'https://external-api.kalshi.com/trade-api/v2/portfolio/orders?limit=5&subaccount=0');
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.equal(request.body, undefined);
    const headers = new Headers(request.headers);
    assert.equal(headers.get('KALSHI-ACCESS-KEY'), keyId);
    assert.equal(headers.get('KALSHI-ACCESS-TIMESTAMP'), String(currentTime));
    const signature = Buffer.from(headers.get('KALSHI-ACCESS-SIGNATURE'), 'base64');
    const message = Buffer.from(`${currentTime}GET/trade-api/v2/portfolio/orders`);
    const options = algorithm === 'ed25519' ? publicKey : { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST };
    assert.equal(verify(algorithm === 'ed25519' ? null : 'sha256', message, options, signature), true);
    assert.equal(verify(algorithm === 'ed25519' ? null : 'sha256', Buffer.from(`${message}?limit=5&subaccount=0`), options, signature), false);
    assert.equal(JSON.stringify(request.headers).includes(privateKeyPem), false);
  });
}

test('demo credentials are pinned to the demo API host and mode is immutable', async () => {
  const { client, calls } = fixture({ mode: 'demo' });
  await client.read('/portfolio/balance');
  assert.equal(new URL(calls[0].url).origin, 'https://external-api.demo.kalshi.co');
  try { client.mode = 'live'; } catch {}
  await client.read('/portfolio/balance');
  assert.equal(new URL(calls[1].url).origin, 'https://external-api.demo.kalshi.co');
});

test('only account aggregation and permission inspection routes are exposed', async () => {
  const { client, calls } = fixture();
  for (const path of ['/portfolio/balance', '/portfolio/positions', '/portfolio/fills', '/portfolio/settlements', '/portfolio/orders', '/api_keys']) await client.read(path);
  assert.equal(calls.length, 6);
  assert.equal(calls.every(call => call.method === 'GET' && !call.body), true);
  for (const name of ['submitOrder', 'amendOrder', 'cancelOrder', 'transfer', 'fund', 'post', 'request', 'signedWrite', 'createKey']) assert.equal(typeof client[name], 'undefined', name);
});

test('arbitrary routes, origin changes, path disguises and query injection are denied before network', async () => {
  const { client, calls } = fixture();
  for (const path of [
    '/portfolio/orders/any-id', '/portfolio/orders/batched', '/portfolio/order_groups', '/portfolio/positions/X/exit_trigger',
    '/portfolio/subaccounts/transfer', '/markets', '/historical/orders', '/api_keys/generate',
    'https://attacker.invalid/portfolio/balance', '//attacker.invalid/portfolio/balance', '/portfolio/../portfolio/balance',
    '/portfolio/%62alance', '/portfolio/balance#fragment', '/portfolio/balance?method=POST',
    '/portfolio/balance?subaccount=0&subaccount=1', '/portfolio/balance?subaccount=-1',
    '/portfolio/balance?subaccount=1.1', '/portfolio/balance?subaccount=64',
    '/portfolio/orders?limit=0', '/portfolio/orders?limit=1001', '/portfolio/orders?limit=1&body=x',
    '/portfolio/orders?status=anything', '/portfolio/orders?cursor=%00', '/api_keys?foo=x',
  ]) await assert.rejects(async () => client.read(path), undefined, path);
  assert.equal(calls.length, 0);
});

test('request options cannot introduce methods, bodies, headers or an alternate host', async () => {
  const { client, calls } = fixture();
  for (const options of [{ method: 'POST' }, { body: '{}' }, { headers: { authorization: 'secret' } }, { host: 'https://attacker.invalid' }, {}]) {
    await assert.rejects(client.read('/portfolio/orders', options));
  }
  assert.equal(calls.length, 0);
});

test('redirect, network, HTTP and malformed response failures never return provider secrets', async () => {
  for (const kind of ['network', 'redirect', 'rejected', 'malformed']) {
    let secret;
    const { client, privateKeyPem, keyId } = fixture({ fetchImpl: async () => {
      if (kind === 'network') throw new Error(secret);
      if (kind === 'redirect') return new Response('', { status: 302, headers: { location: 'https://attacker.invalid' } });
      if (kind === 'rejected') return new Response(JSON.stringify({ message: secret, error: { code: secret } }), { status: 401 });
      return new Response(secret, { status: 200 });
    } });
    secret = `${keyId}\n${privateKeyPem}`;
    let caught;
    try { await client.read('/portfolio/balance'); } catch (error) { caught = error; }
    assert.ok(caught, kind);
    assert.equal(String(caught).includes(keyId), false, kind);
    assert.equal(String(caught).includes(privateKeyPem), false, kind);
  }
});

test('unsupported key types and invalid mode/credentials cannot reach the network', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  for (const args of [
    { mode: 'live', keyId: randomUUID(), privateKeyPem },
    { mode: 'paper', keyId: randomUUID(), privateKeyPem },
    { mode: 'live', keyId: 'key\r\nInjected: x', privateKeyPem },
    { mode: 'live', keyId: randomUUID(), privateKeyPem: 'secret-invalid-key' },
  ]) assert.throws(() => new KalshiReadClient({ ...args, fetchImpl: () => { throw new Error('network must not run'); } }));
});
