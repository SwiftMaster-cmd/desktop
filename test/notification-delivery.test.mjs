import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomBytes, hkdfSync, createDecipheriv } from 'node:crypto';
import { createNotifier } from '../local-host/notify.mjs';

const SESSION = '2acf2298-05b4-4344-8d59-a8227cca404f';
const reply = { title: 'Claude replied', body: 'Finished.', tag: 'task-reply', url: `/?view=claude&chat=claude&session=${SESSION}` };

async function fixture(t, { statuses = [], fetchPush, listTasks } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'notification-delivery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-10T18:00:00Z');
  const devices = new Map(), sent = [], local = [];
  function subscription(n) {
    const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16);
    const endpoint = `https://fcm.googleapis.com/fcm/send/delivery-${n}`;
    devices.set(endpoint, { ua, auth });
    return { endpoint, keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') } };
  }
  function decrypt(url, init) {
    const { ua, auth } = devices.get(url), bytes = Buffer.from(init.body);
    const salt = bytes.subarray(0, 16), pubLength = bytes[20], asPublic = bytes.subarray(21, 21 + pubLength), encrypted = bytes.subarray(21 + pubLength);
    const shared = ua.computeSecret(asPublic), ikm = Buffer.from(hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce); decipher.setAuthTag(encrypted.subarray(-16));
    const plain = Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]);
    assert.equal(plain.at(-1), 2);
    return JSON.parse(plain.subarray(0, -1).toString());
  }
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1')) { local.push({ url, init }); return { ok: true, status: 200, body: null, json: async () => ({}) }; }
    const payload = decrypt(url, init); sent.push({ url, payload });
    return fetchPush ? fetchPush({ url, init, payload }) : { status: statuses.length ? statuses.shift() : 201 };
  };
  const make = (extra = {}) => createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, listTasks, ...extra });
  return { dir, sent, local, make, subscription, advance: (ms) => { clock += ms; }, iso: () => new Date(clock).toISOString() };
}

test('one-off pushes retry only failed devices after restart, preserving accepted recipients and never persisting tokens', async (t) => {
  const f = await fixture(t, { statuses: [201, 503, 201] }), n = f.make();
  await n.subscribe({ subscription: f.subscription(1), label: 'Phone' });
  await n.subscribe({ subscription: f.subscription(2), label: 'Laptop' });
  await n.notifyEvent('reply:one', 'workDone', reply);
  assert.equal(f.sent.length, 2);
  assert.deepEqual((await n.status()).deliveries.map((d) => d.stage).sort(), ['accepted', 'queued']);
  assert.equal((await n.load()).sent?.['reply:one'], undefined, 'not settled while one device is pending');
  f.advance(30001);
  const restarted = f.make(); await restarted.tick();
  assert.equal(f.sent.length, 3); assert.equal(f.sent[2].url, f.sent[1].url);
  assert.equal(f.sent[2].payload.receipt.id, f.sent[1].payload.receipt.id, 'same recipient delivery is retried');
  assert.notEqual(f.sent[2].payload.receipt.token, f.sent[1].payload.receipt.token, 'attempt token rotates');
  await restarted.receipt({ ...f.sent[1].payload.receipt, what: 'shown', front: 0 });
  assert.equal((await restarted.status()).deliveries.find((d) => d.id === f.sent[1].payload.receipt.id).stage, 'shown', 'a delayed earlier-attempt receipt remains valid');
  await restarted.notifyEvent('reply:one', 'workDone', reply); await restarted.tick();
  assert.equal(f.sent.length, 3);
  const stored = await readFile(join(f.dir, 'notify', 'state.json'), 'utf8');
  for (const { payload } of f.sent) assert.ok(!stored.includes(payload.receipt.token));
  assert.ok(stored.includes('tokenHashes'));
});

test('one-off retries are bounded and preferences can cancel a queued retry', async (t) => {
  const f = await fixture(t, { fetchPush: async () => ({ status: 503 }) }), n = f.make();
  await n.subscribe({ subscription: f.subscription(1) });
  await n.notifyEvent('reply:exhausted', 'workDone', reply);
  for (const delay of [30001, 120001, 600001, 600001]) { f.advance(delay); await f.make().tick(); }
  assert.equal(f.sent.length, 4);
  const exhausted = (await n.status()).deliveries.find((d) => d.id === f.sent[0].payload.receipt.id);
  assert.equal(exhausted.stage, 'failed');
  await n.notifyEvent('reply:cancelled', 'workDone', reply); const before = f.sent.length;
  await n.setPrefs({ workDone: false }); f.advance(30001); await n.tick();
  assert.equal(f.sent.length, before);
  assert.equal((await n.status()).deliveries.find((d) => d.id === f.sent.at(-1).payload.receipt.id).stage, 'suppressed');
});

test('pre-event foreground heartbeat defers a matching reply, then a background device receives it when that heartbeat expires', async (t) => {
  const f = await fixture(t), n = f.make(), sub = f.subscription(1);
  await n.subscribe({ subscription: sub });
  n.presence({ endpoint: sub.endpoint, visible: true, chat: 'claude', sessionId: SESSION });
  f.advance(100); await n.notifyEvent('reply:background', 'workDone', reply);
  assert.equal(f.sent.length, 0); assert.equal((await n.status()).deliveries[0].stage, 'queued');
  f.advance(30001); await n.tick();
  assert.equal(f.sent.length, 1); assert.equal((await n.status()).deliveries[0].stage, 'accepted');
});

test('only fresh post-event presence in that exact conversation suppresses chat alerts; scheduled alerts still send', async (t) => {
  const f = await fixture(t), n = f.make(), sub = f.subscription(1);
  await n.subscribe({ subscription: sub });
  n.presence({ endpoint: sub.endpoint, visible: true, chat: 'claude', sessionId: SESSION });
  f.advance(100); await n.notifyEvent('reply:viewed', 'workDone', reply);
  f.advance(100); n.presence({ endpoint: sub.endpoint, visible: true, chat: 'claude', sessionId: SESSION });
  f.advance(5001); await n.tick();
  assert.equal(f.sent.length, 0); assert.equal((await n.status()).deliveries[0].stage, 'suppressed');
  await n.notifyEvent('reply:other-session', 'workDone', { ...reply, url: '/?view=claude&chat=claude&session=different' });
  assert.equal(f.sent.length, 1, 'another conversation remains eligible');
  await n.notifyEvent('shift:scheduled', 'shifts', { ...reply, tag: 'shift-start' });
  assert.equal(f.sent.length, 2, 'a scheduled alert is not consumed by chat presence');
});

test('queued working alerts are cancelled when their task completes, so they cannot replace the finished reply', async (t) => {
  let tasks = [];
  const f = await fixture(t, { listTasks: () => tasks }), n = f.make(), sub = f.subscription(1);
  await n.subscribe({ subscription: sub }); await n.watchTasks();
  n.presence({ endpoint: sub.endpoint, visible: true, chat: 'claude', sessionId: SESSION });
  f.advance(100);
  tasks = [{ id: 'task', provider: 'claude', sessionId: SESSION, title: 'Task', status: 'running', resources: [{ kind: 'path', value: '/x' }], createdAt: new Date(Date.parse(f.iso()) - 30000).toISOString() }];
  await n.watchTasks(); assert.equal(f.sent.length, 0);
  tasks[0] = { ...tasks[0], status: 'completed', finishedAt: f.iso(), summary: 'Finished.' };
  f.advance(30001); await n.tick(); await n.watchTasks();
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].payload.title, 'Claude finished a build');
  const st = await n.load(), working = Object.values(st.deliveries).find((d) => d.key === 'task:start');
  assert.equal(working.stage, 'suppressed'); assert.match(working.reason, /superseded/);
});

test('correlated receipts prove display separately from acceptance and survive arrival before the provider response', async (t) => {
  let n;
  const f = await fixture(t, { fetchPush: async ({ payload }) => {
    await n.receipt({ ...payload.receipt, what: 'shown', front: 0 });
    return { status: 503 };
  } });
  n = f.make(); await n.subscribe({ subscription: f.subscription(1), label: 'Phone' });
  await n.notifyEvent('reply:receipt-race', 'workDone', reply);
  let d = (await n.status()).deliveries[0];
  assert.equal(d.stage, 'shown'); assert.equal(d.accepted, true); assert.ok(d.shownAt); assert.equal(d.shownFront, 0);
  const proof = f.sent[0].payload.receipt;
  await assert.rejects(n.receipt({ ...proof, token: 'bad', what: 'shown', front: 0 }), { status: 403 });
  await n.receipt({ ...proof, what: 'opened', front: 1 });
  await n.receipt({ ...proof, what: 'shown', front: 1 });
  d = (await n.status()).deliveries[0]; assert.equal(d.stage, 'opened'); assert.equal(d.shownFront, 0); assert.equal(d.openedFront, 1);
  const safe = JSON.stringify(await n.status()); assert.ok(!safe.includes(proof.token)); assert.ok(!safe.includes('tokenHashes'));
});

test('test notifications target one registered endpoint and report accepted without claiming shown', async (t) => {
  const f = await fixture(t), n = f.make(), a = f.subscription(1), b = f.subscription(2);
  await n.subscribe({ subscription: a, label: 'Phone' }); await n.subscribe({ subscription: b, label: 'Laptop' });
  const r = await n.test({ endpoint: a.endpoint });
  assert.equal(f.sent.length, 1); assert.equal(f.sent[0].url, a.endpoint);
  assert.equal(r.sent, 1); assert.equal(r.total, 1); assert.equal(r.deliveries[0].id, f.sent[0].payload.receipt.id);
  assert.equal(r.deliveries[0].accepted, true); assert.equal(r.deliveries[0].shownAt, null);
  await assert.rejects(n.test({ endpoint: 'https://fcm.googleapis.com/not-registered' }), { status: 409 });
});

test('a hanging push request times out and leaves a bounded retry instead of stalling the scheduler', async (t) => {
  const f = await fixture(t, { fetchPush: () => new Promise(() => {}) }), n = f.make({ pushTimeoutMs: 15 });
  await n.subscribe({ subscription: f.subscription(1) });
  const began = Date.now(); await n.notifyEvent('reply:timeout', 'workDone', reply);
  assert.ok(Date.now() - began < 1000);
  const d = (await n.status()).deliveries[0]; assert.equal(d.stage, 'queued'); assert.match(d.reason, /timed out/);
});

test('coach check-ins use a matching loopback Origin and receipts keep the owner-only route boundary', async (t) => {
  const shift = { id: 'ot', title: 'Walmart — OT shift (day off)', startAt: '2026-12-10T09:00:00Z', endAt: '2026-12-10T18:00:00Z', timeZone: 'America/Chicago' };
  const f = await fixture(t), n = f.make({ fetchEvents: async () => [shift] });
  await n.subscribe({ subscription: f.subscription(1) });
  await writeFile(join(f.dir, 'notify', 'checkins.json'), JSON.stringify({ times: [], session: SESSION }));
  f.advance(1000); await n.runShifts();
  const coach = f.local.find((x) => x.url.endsWith('/local/claude')); assert.ok(coach);
  assert.equal(coach.init.headers.origin, new URL(coach.url).origin);
  let code;
  const req = Object.assign((async function* () { yield '{}'; })(), { url: '/local/notify/receipt', method: 'POST', headers: { host: 'localhost', origin: 'https://evil.example' }, socket: { remoteAddress: '127.0.0.1' } });
  await n(req, { writeHead: (c) => { code = c; }, end() {}, headersSent: false });
  assert.equal(code, 403);
});
