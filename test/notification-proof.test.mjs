import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationProof, verifyNotifications } from '../scripts/verify-notifications.mjs';

test('acceptance, a different device, a foreground display or an older running build cannot pass background proof', () => {
  const base = { update: { bootBuildId: 'new-build' }, expectedBuild: 'new-build', ids: ['target'] };
  assert.equal(notificationProof({ ...base, deliveries: [{ id: 'target', acceptedAt: 'now' }] }).verified, false);
  assert.equal(notificationProof({ ...base, deliveries: [{ id: 'other', shownAt: 'now', shownFront: 0 }] }).verified, false);
  assert.equal(notificationProof({ ...base, deliveries: [{ id: 'target', shownAt: 'now', shownFront: 1 }] }).verified, false);
  const deliveries = [{ id: 'target', shownAt: 'now', shownFront: 0 }];
  assert.equal(notificationProof({ ...base, update: { bootBuildId: 'old-build' }, deliveries }).verified, false);
  assert.equal(notificationProof({ ...base, deliveries }).verified, true);
});

test('live proof waits until the selected device is inactive, sends only once, and waits for its receipt', async () => {
  let clock = 0, reads = 0, sends = 0, receiptReads = 0;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname; let value;
    if (path === '/local/update-status') value = { bootBuildId: 'expected' };
    else if (path === '/local/notify/test') {
      sends++; assert.equal(JSON.parse(init.body).endpoint, 'https://push.example/phone');
      assert.equal(init.headers.origin, 'http://127.0.0.1:3000');
      value = { sent: 1, total: 1, deliveries: [{ id: 'delivery' }] };
    } else {
      reads++; if (sends) receiptReads++;
      value = { devices: [{ id: 'phone', kind: 'phone', label: 'Phone', endpoint: 'https://push.example/phone', active: reads === 1 }], deliveries: sends && receiptReads > 1 ? [{ id: 'delivery', shownAt: 'now', shownFront: 0 }] : [] };
    }
    return { ok: true, json: async () => value };
  };
  const result = await verifyNotifications({ fetchImpl, expectedBuild: 'expected', sendTest: true, now: () => clock, pause: async ms => { clock += ms; }, pollMs: 100, timeoutMs: 1000 });
  assert.equal(sends, 1); assert.equal(result.verified, true); assert.equal(result.stage, 'background-shown');
});

test('a staged build cannot send a misleading test, and missing device proof stays unverified', async () => {
  let sends = 0, clock = 0;
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/local/notify/test') sends++;
    return { ok: true, json: async () => path === '/local/update-status' ? { bootBuildId: 'old' } : { devices: [] } };
  };
  const result = await verifyNotifications({ fetchImpl, expectedBuild: 'new', sendTest: true });
  assert.equal(result.stage, 'activation-pending'); assert.equal(result.verified, false); assert.equal(sends, 0);
});
