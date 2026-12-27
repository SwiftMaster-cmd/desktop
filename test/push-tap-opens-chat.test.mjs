import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomBytes, hkdfSync, createDecipheriv } from 'node:crypto';
import { createNotifier } from '../local-host/notify.mjs';

// Owner, Dec 26: tapping a check-in (or nudge / shift) push must open that chat, not whichever chat was open last.
const COACH = '2acf2298-05b4-4344-8d59-a8227cca404f';
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'push-tap-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'notify'), { recursive: true });
  await writeFile(join(dir, 'notify', 'checkins.json'), JSON.stringify({ session: COACH }));
  const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16), sent = [];
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1')) return { ok: true, status: 200, body: null, json: async () => ({}) };
    const bytes = Buffer.from(init.body), salt = bytes.subarray(0, 16), n = bytes[20], as = bytes.subarray(21, 21 + n), enc = bytes.subarray(21 + n);
    const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32));
    const d = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)), Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)));
    d.setAuthTag(enc.subarray(-16)); const plain = Buffer.concat([d.update(enc.subarray(0, -16)), d.final()]);
    sent.push(JSON.parse(plain.subarray(0, -1).toString())); return { status: 201 };
  };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => Date.parse('2026-12-26T18:00:00Z'), listTasks: () => [] });
  await n.subscribe({ subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/tap', keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') } }, label: 'Phone' });
  return { n, sent };
}

test('a bare check-in / nudge link opens the coach chat session', async (t) => {
  const { n, sent } = await setup(t);
  await n.notifyEvent('checkin:2026-12-26:12:00', 'reminders', { title: 'Check-in', body: 'Midday', tag: 'checkin-12:00', url: '/?view=claude' });
  await n.notifyEvent('shift:x', 'shifts', { title: 'Shift', body: 'Soon', tag: 'shift-start', url: '/?view=claude' });
  assert.equal(sent.length, 2);
  for (const p of sent) assert.equal(p.url, `/?view=claude&chat=claude&session=${COACH}`);
});

test('links that already name a chat or another screen are left alone', async (t) => {
  const { n, sent } = await setup(t);
  await n.notifyEvent('people:main:1', 'people', { title: 'Gabe', body: 'hi', tag: 'people-main', url: '/?view=claude&chat=people' });
  await n.notifyEvent('reminder:1', 'reminders', { title: 'Reminder', body: 'x', tag: 'reminder-1', url: '/?view=reminders&reminder=1' });
  assert.deepEqual(sent.map((p) => p.url), ['/?view=claude&chat=people', '/?view=reminders&reminder=1']);
});

test('tapping a people-message push while the app is open switches to the people chat', async () => {
  const src = await readFile(new URL('../public/claude-terminal.mjs', import.meta.url), 'utf8');
  const handler = src.slice(src.indexOf("e.data?.type !== 'open-url'"), src.indexOf("reloadFor(\"notify-tap\""));
  assert.match(handler, /'people'\]\.includes\(chat\)/);
});
