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
    if (String(url).startsWith('http://127.0.0.1')) { local.push({ url, init }); return { ok: true, status: 200, body: null, json: async () => (String(url).includes('/local/health/') ? HEALTH : String(url).includes('/local/email/') ? EMAIL : {}) }; }
    const payload = decrypt(url, init); sent.push({ url, payload });
    return fetchPush ? fetchPush({ url, init, payload }) : { status: statuses.length ? statuses.shift() : 201 };
  };
  const make = (extra = {}) => createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, listTasks, ...extra });
  return { dir, sent, local, make, subscription, advance: (ms) => { clock += ms; }, iso: () => new Date(clock).toISOString() };
}

const HEALTH = { date: '2026-12-10', ring: { source: 'watch', steps: 940, hrLast: 80, syncedAt: Date.parse('2026-12-10T17:50:00Z') / 1000 }, sleep: { day: '2026-12-10', start: Date.parse('2026-12-10T06:00:00Z') / 1000, end: Date.parse('2026-12-10T11:30:00Z') / 1000, asleepMin: 330 } };
const EMAIL = { ok: true, scanned: 7, counts: { bill: 1, bank: 0, security: 0, receipt: 0 }, items: [{ actionable: true, seen: false, category: 'bill', categoryLabel: 'Bill', subject: 'Electric bill due' }] };

test('every coach check-in carries fresh health, money and email in its prompt', async (t) => {
  const f = await fixture(t);
  const at = Date.parse('2026-12-10T18:00:00Z'), d = new Date(at), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const n = f.make({ fetchMoney: async () => ({ syncedAt: at - 3600e3, txs: [{ trn_id: 'a', amount: 21.79, is_debit: true, date: new Date(at - 3600e3).toISOString(), merchant_name: 'Country Guyz', type: 'PostedTransaction' }] }) });
  await n.subscribe({ subscription: f.subscription(1) });
  await writeFile(join(f.dir, 'notify', 'checkins.json'), JSON.stringify({ times: [hm], session: SESSION }));
  f.advance(1000); await n.runCheckins();
  const coach = f.local.find((x) => x.url.endsWith('/local/claude')); assert.ok(coach, 'check-in posted to the coach chat');
  const { prompt, sessionId } = JSON.parse(coach.init.body);
  assert.equal(sessionId, SESSION);
  assert.match(prompt, /Automatic coach check-in/);
  assert.match(prompt, /940 steps/);
  assert.match(prompt, /Sleep last night: 5h 30m/);
  assert.match(prompt, /Country Guyz \$21\.79/);
  assert.match(prompt, /Bill: "Electric bill due"/);
});
