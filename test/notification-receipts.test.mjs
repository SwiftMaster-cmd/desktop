import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createParallelChatRouter } from '../public/claude-terminal.mjs';
import { publishNotificationContext, watchNotificationContext } from '../public/notification-context.mjs';

const proof = { id: '3ac57993-6392-4c48-a38b-61b338d4ace0', token: 'a'.repeat(43) };
async function worker({ offline = false, displayFails = false, clients = [], uncontrolled = [], storage = new Map() } = {}) {
  const handlers = {}, posted = [], order = [], shown = [];
  const self = {
    addEventListener: (name, fn) => { handlers[name] = fn; }, location: { origin: 'https://desktop.example' },
    registration: { showNotification: async (title, options) => { if (displayFails) throw new Error('Display failed'); order.push('shown'); shown.push({ title, ...options }); } },
    clients: { matchAll: async (options) => options.includeUncontrolled ? [...clients, ...uncontrolled] : clients, openWindow: async () => {}, claim: async () => {} },
  };
  const caches = { open: async (name) => ({
    match: async (key) => storage.has(name + key) ? new Response(storage.get(name + key)) : undefined,
    put: async (key, value) => storage.set(name + key, await value.text()),
    delete: async (key) => storage.delete(name + key),
  }) };
  const fetch = async (url, init) => {
    if (offline) throw new Error('Offline');
    const body = JSON.parse(init.body); posted.push({ url, body }); order.push(url);
    return { ok: true, status: 200 };
  };
  vm.runInNewContext(await readFile(new URL('../public/notify-sw.js', import.meta.url), 'utf8'), { self, caches, fetch, Response, URL, Date, Number, JSON, Promise, String, Math, AbortController, setTimeout, clearTimeout });
  const fire = async (name, data = {}) => { let done; handlers[name]({ ...data, waitUntil: (p) => { done = p; } }); await done; };
  return { posted, order, shown, storage, fire, push: (data) => fire('push', { data: { json: () => data } }) };
}

test('a closed-app worker acknowledges the exact notification only after display succeeds', async () => {
  const w = await worker();
  await w.push({ title: 'Private title', body: 'Private body', tag: 'desktop-test', receipt: proof });
  const receipt = w.posted.find((p) => p.url === '/local/notify/receipt');
  assert.equal(receipt.body.id, proof.id); assert.equal(receipt.body.token, proof.token);
  assert.equal(receipt.body.what, 'shown'); assert.equal(receipt.body.front, 0);
  assert.ok(w.order.indexOf('shown') < w.order.indexOf('/local/notify/receipt'));
  assert.ok(!JSON.stringify(receipt).includes('Private'));
  const broken = await worker({ displayFails: true });
  await assert.rejects(() => broken.push({ receipt: proof }), /Display failed/);
  assert.equal(broken.posted.length, 0, 'failed showNotification cannot become shown proof');
});

test('an offline device persists its proof and flushes it after app resume, across worker restarts', async () => {
  const first = await worker({ offline: true }); await first.push({ receipt: proof });
  assert.ok([...first.storage.keys()].some((k) => k.startsWith('notify-receipts-v1')));
  const resumed = await worker({ storage: first.storage });
  await resumed.fire('message', { data: { type: 'flush-notification-receipts' } });
  const rows = resumed.posted.filter((p) => p.url === '/local/notify/receipt');
  assert.equal(rows.length, 1); assert.equal(rows[0].body.id, proof.id); assert.equal(rows[0].body.front, 0);
  await resumed.fire('message', { data: { type: 'flush-notification-receipts' } });
  assert.equal(resumed.posted.filter((p) => p.url === '/local/notify/receipt').length, 1);
});

test('opening reports the same receipt identity and preserves foreground context', async () => {
  const w = await worker({ clients: [{ visibilityState: 'visible', focused: true, url: 'https://desktop.example/', navigate() {}, focus: async () => {}, postMessage() {} }] });
  await w.push({ receipt: proof });
  await w.fire('notificationclick', { notification: { close() {}, data: w.shown[0].data } });
  const rows = w.posted.filter((p) => p.url === '/local/notify/receipt');
  assert.deepEqual(rows.map((p) => [p.body.id, p.body.what, p.body.front]), [[proof.id, 'shown', 1], [proof.id, 'opened', 1]]);
});

test('chat presence follows the visible conversation, learned identity, terminal and lock', () => {
  const seen = [], contexts = [];
  const router = createParallelChatRouter({ onVisible: (c) => seen.push(c), mount: (c) => {
    contexts.push(c); return { show() {}, hide() {}, lock() {}, isWorking: () => false };
  } });
  router.select('codex', { fresh: true }); router.setVisible(true);
  contexts[0].onIdentity('session-a');
  assert.deepEqual(seen.at(-1), { chat: 'codex', sessionId: 'session-a' });
  router.select('claude', { sessionId: 'session-b' });
  assert.deepEqual(seen.at(-1), { chat: 'claude', sessionId: 'session-b' });
  router.select('claude', { sessionId: 'session-b', tab: 'terminal' }); assert.equal(seen.at(-1), null);
  router.lock(); assert.equal(seen.at(-1), null);
});

test('lazy notification initialization receives the chat selected before its listener existed', () => {
  publishNotificationContext({ chat: 'codex', sessionId: 'already-open' });
  const seen = [], stop = watchNotificationContext(context => seen.push(context));
  assert.deepEqual(seen, [{ chat: 'codex', sessionId: 'already-open' }]);
  publishNotificationContext(null); assert.equal(seen.at(-1), null); stop();
});

test('a foreground window awaiting worker control cannot become false background proof', async () => {
  const w = await worker({ uncontrolled: [{ visibilityState: 'visible', focused: true }] });
  await w.push({ receipt: proof });
  assert.equal(w.posted.find(p => p.url === '/local/notify/receipt').body.front, 1);
});
