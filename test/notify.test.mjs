import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomBytes } from 'node:crypto';
import { createNotifier, validSubscription } from '../local-host/notify.mjs';

const keys = () => { const e = createECDH('prime256v1'); e.generateKeys(); return { p256dh: e.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') }; };
const sub = (n = 1) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: keys() });
async function fixture(t, { statuses = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'notify-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-02T12:00:00Z'); const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, headers: init.headers, bytes: init.body.length }); return { status: statuses.length ? statuses.shift() : 201 }; };
  const make = () => createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, subject: 'mailto:test@example.test' });
  return { dir, sent, make, n: make(), at: (iso) => { clock = Date.parse(iso); }, advance: (ms) => { clock += ms; } };
}
const reminder = (id, dueAt, extra = {}) => ({ id, title: 'Call the bank', dueAt, completed: false, archived: false, ...extra });

test('only real browser push endpoints with keys are accepted', () => {
  assert.ok(validSubscription(sub()));
  assert.ok(!validSubscription({ ...sub(), endpoint: 'http://fcm.googleapis.com/x' }));
  assert.ok(!validSubscription({ ...sub(), endpoint: 'https://192.168.1.10/push' }));
  assert.ok(!validSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'short', auth: 'x' } }));
});

test('a due reminder is sent once per device, encrypted, with VAPID; replays and later ticks do not duplicate', async (t) => {
  const f = await fixture(t); await f.n.subscribe({ subscription: sub(1), label: 'iPhone' }); await f.n.subscribe({ subscription: sub(2), label: 'Laptop' });
  await f.n.sync({ reminders: [reminder('r1', '2026-12-02T12:05:00Z')] });
  assert.equal(await f.n.tick(), 0); assert.equal(f.sent.length, 0);
  f.at('2026-12-02T12:05:01Z'); await f.n.tick();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[0].headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
  assert.equal(f.sent[0].headers['Content-Encoding'], 'aes128gcm');
  await f.n.sync({ reminders: [reminder('r1', '2026-12-02T12:05:00Z')] }); f.advance(60e3); await f.n.tick();
  assert.equal(f.sent.length, 2);
  const st = await f.n.load(); assert.equal(Object.values(st.jobs)[0].status, 'sent');
  assert.ok(!JSON.stringify(await f.n.status()).includes('"d"'), 'private key never leaves the laptop');
  assert.equal(((await stat(join(f.dir, 'notify', 'vapid.json'))).mode & 0o777), 0o600);
});

test('completed and rescheduled reminders never alert at their old time; overdue-at-sync is not spammed', async (t) => {
  const f = await fixture(t); await f.n.subscribe({ subscription: sub() });
  await f.n.sync({ reminders: [reminder('done', '2026-12-02T12:05:00Z'), reminder('moved', '2026-12-02T12:05:00Z'), reminder('old', '2026-12-01T09:00:00Z')] });
  await f.n.sync({ reminders: [reminder('done', '2026-12-02T12:05:00Z', { completed: true }), reminder('moved', '2026-12-02T15:00:00Z'), reminder('old', '2026-12-01T09:00:00Z')] });
  f.at('2026-12-02T12:06:00Z'); await f.n.tick();
  assert.equal(f.sent.length, 0);
  const jobs = Object.values((await f.n.load()).jobs);
  assert.deepEqual(jobs.map((j) => [j.key.split('@')[0], j.status]).sort(), [['done', 'cancelled'], ['moved', 'cancelled'], ['moved', 'pending'], ['old', 'skipped']].sort());
  f.at('2026-12-02T15:00:30Z'); await f.n.tick(); assert.equal(f.sent.length, 1);
});

test('failures retry with backoff without re-sending to devices that already got it; expired devices are removed', async (t) => {
  const f = await fixture(t, { statuses: [201, 500, 410] });
  await f.n.subscribe({ subscription: sub(1), label: 'A' }); await f.n.subscribe({ subscription: sub(2), label: 'B' }); await f.n.subscribe({ subscription: sub(3), label: 'C' });
  await f.n.sync({ reminders: [reminder('r', '2026-12-02T12:01:00Z')] });
  f.at('2026-12-02T12:01:05Z'); await f.n.tick();
  let s = await f.n.load(); const job = Object.values(s.jobs)[0];
  assert.equal(job.status, 'pending'); assert.equal(Object.keys(job.delivered).length, 1); assert.equal(s.devices.length, 2, 'C (410) removed');
  f.advance(10e3); await f.n.tick(); assert.equal(f.sent.length, 3, 'backoff respected');
  f.advance(30e3); await f.n.tick();
  assert.equal(f.sent.length, 4, 'only the failed device is retried');
  s = await f.n.load(); assert.equal(Object.values(s.jobs)[0].status, 'sent'); assert.ok(s.attempts.length >= 4);
});

test('two schedulers on the same data claim a due job once', async (t) => {
  const f = await fixture(t); await f.n.subscribe({ subscription: sub() });
  await f.n.sync({ reminders: [reminder('r', '2026-12-02T12:01:00Z')] });
  f.at('2026-12-02T12:02:00Z');
  const other = f.make();
  await Promise.all([f.n.tick(), other.tick(), f.n.tick()]);
  await other.tick(); await f.n.tick();
  assert.equal(f.sent.length, 1);
});

test('notify routes are owner-only: public tunnel and cross-site writes are refused before any state is read', async (t) => {
  const f = await fixture(t);
  const call = async (headers, method = 'POST') => { let code, body = ''; const res = { writeHead: (c) => { code = c; }, end: (b) => { body = b; }, headersSent: false };
    const req = Object.assign((async function* () { yield '{}'; })(), { url: '/local/notify/test', method, headers, socket: { remoteAddress: '127.0.0.1' } });
    await f.n(req, res); return { code, body }; };
  assert.equal((await call({ host: 'localhost', 'cf-ray': 'x' })).code, 403);
  assert.equal((await call({ host: 'localhost', origin: 'https://evil.example' })).code, 403);
});

test('work alerts: existing tasks are history, plain replies stay quiet, alerts and builds notify, failures and Together notify once, prefs are honoured', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'notify-work-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-02T12:00:00Z'); const sent = []; let tasks = [];
  const fetchImpl = async (url, init) => { sent.push(url); return { status: 201 }; };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, listTasks: () => tasks });
  await n.subscribe({ subscription: sub(1) });
  const iso = (ms) => new Date(ms).toISOString();
  tasks = [{ id: 'old', provider: 'claude', title: 'Old', status: 'completed', createdAt: iso(clock - 9e5), finishedAt: iso(clock - 6e5) }];
  await n.watchTasks(); assert.equal(sent.length, 0, 'seeded history');
  tasks.push({ id: 'quick', provider: 'codex', title: 'Quick', status: 'running', createdAt: iso(clock - 5e3) });
  tasks.push({ id: 'long', provider: 'claude', title: 'Long job', status: 'running', createdAt: iso(clock - 30e3), resources: [{ kind: 'path', value: '/x' }] });
  tasks.push({ id: 'chat', provider: 'claude', title: 'Just talking', status: 'running', createdAt: iso(clock - 30e3) });
  await n.watchTasks(); assert.equal(sent.length, 1, 'only the long build announces working');
  await n.watchTasks(); assert.equal(sent.length, 1, 'no repeat');
  tasks = tasks.map((x) => x.id === 'quick' ? { ...x, status: 'completed', finishedAt: iso(clock) } : x.id === 'long' ? { ...x, status: 'failed', finishedAt: iso(clock) } : x.id === 'chat' ? { ...x, status: 'completed', summary: 'Here is your answer.', finishedAt: iso(clock) } : x);
  await n.watchTasks(); assert.equal(sent.length, 2, 'plain replies quiet; long failed');
  tasks.push({ id: 'scan', provider: 'claude', title: 'Automatic email scan (13:28). 1 new email', status: 'completed', createdAt: iso(clock - 4e3), finishedAt: iso(clock) });
  tasks.push({ id: 'ship', provider: 'claude', title: 'Fix it', status: 'completed', summary: 'Done. Committed 75a9beb.', createdAt: iso(clock - 4e3), finishedAt: iso(clock) });
  await n.watchTasks(); assert.equal(sent.length, 4, 'alert turn + finished build');
  await n.togetherRound({ roomId: 'room', roundId: 'r1', title: 'Plan', status: 'completed', steps: [{ speaker: 'codex', status: 'completed' }] });
  await n.togetherRound({ roomId: 'room', roundId: 'r1', title: 'Plan', status: 'completed', steps: [] });
  assert.equal(sent.length, 5, 'Together once per round');
  await n.setPrefs({ workDone: false });
  tasks.push({ id: 'next', provider: 'codex', title: 'Automatic coach check-in', status: 'completed', createdAt: iso(clock - 4e3), finishedAt: iso(clock) });
  await n.watchTasks(); assert.equal(sent.length, 5, 'finished alerts turned off');
  assert.equal((await n.status()).prefs.workDone, false);
});

test('a finished build stays quiet while any page is open on the device, and pings once you leave', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'notify-build-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-02T12:00:00Z'); const sent = []; let tasks = [];
  const fetchImpl = async (url) => { sent.push(url); return { status: 201 }; };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, listTasks: () => tasks });
  const s1 = sub(7); await n.subscribe({ subscription: s1 });
  const iso = (ms) => new Date(ms).toISOString();
  await n.watchTasks();
  n.presence({ endpoint: s1.endpoint, sessionId: 'other-session', chat: 'claude' });
  clock += 1000;
  tasks = [{ id: 'b1', provider: 'claude', sessionId: 'build-session', title: 'Build', status: 'completed', summary: 'Shipped.', createdAt: iso(clock - 9e4), finishedAt: iso(clock) }];
  await n.watchTasks(); assert.equal(sent.length, 0, 'owner is on the page (a different chat): no ping');
  n.presence({ endpoint: s1.endpoint, sessionId: 'other-session', chat: 'claude' });
  clock += 1000;
  tasks.push({ id: 'b2', provider: 'claude', sessionId: 'build-session', title: 'Build 2', status: 'completed', summary: 'Committed abc1234.', createdAt: iso(clock - 9e4), finishedAt: iso(clock) });
  n.presence({ endpoint: s1.endpoint, visible: false });
  await n.watchTasks(); await n.tick?.(); assert.equal(sent.length, 1, 'page closed: the build pings');
});

test('shift alerts: calendar shifts push once in their window, OT end goes to the coach chat, missing facts are listed, pref off silences', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'notify-shift-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const shift = { id: 'm', title: 'Walmart — OT shift (day off)', startAt: '2026-12-07T17:00:00.000Z', endAt: '2026-12-08T02:00:00.000Z', timeZone: 'America/Chicago' };
  let clock = Date.parse(shift.startAt) - 3600e3 + 60e3; const sent = [];
  const fetchImpl = async (url, init) => { sent.push(String(url)); return { ok: true, status: 201, body: null }; };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, fetchEvents: async () => [shift] });
  await n.subscribe({ subscription: sub(1) });
  await n.runShifts(); await n.runShifts();
  assert.equal(sent.length, 1, '"shift in 1 hour" sent once');
  const st = await n.shiftStatus(); for (const k of ['commuteMin', 'readyMin', 'sleepHours', 'windDownMin', 'otBreak', 'onepayReconnect', 'sleepData']) assert.ok(st.missing.includes(k), k);
  await writeFile(join(dir, 'notify', 'checkins.json'), JSON.stringify({ times: [], session: '2acf2298-05b4-4344-8d59-a8227cca404f' }));
  clock = Date.parse(shift.endAt) + 60e3; await n.runShifts();
  assert.ok(sent.at(-1).endsWith('/local/claude'), 'OT end posted into the coach chat');
  await n.setPrefs({ shifts: false }); const before = sent.length;
  clock = Date.parse('2026-12-08T16:01:00Z'); const tue = { ...shift, id: 't', startAt: '2026-12-08T17:00:00.000Z', endAt: '2026-12-09T02:00:00.000Z' };
  const n2 = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, fetchEvents: async () => [tue] });
  await n2.runShifts(); assert.equal(sent.length, before, 'shift alerts off');
});

test('a swapped subscription replaces the old one; a same-name device that never shows its pushes is retired', async (t) => {
  const f = await fixture(t); const a = sub(1), b = sub(2), c = sub(3);
  await f.n.subscribe({ subscription: a, label: 'iPhone · Safari', kind: 'phone' });
  await f.n.subscribe({ subscription: b, replaces: a.endpoint });
  let devs = (await f.n.status()).devices; assert.equal(devs.length, 1); assert.equal(devs[0].endpoint, b.endpoint); assert.equal(devs[0].label, 'iPhone · Safari', 'label carried over');
  // b gets 20 pushes Apple accepts but the phone never shows; a new subscription with the same name retires it.
  const st = JSON.parse(await readFile(join(f.dir, 'notify', 'state.json'), 'utf8')), id = st.devices[0].id;
  for (let i = 0; i < 20; i++) st.deliveries['x' + i] = { id: 'x' + i, deviceId: id, stage: 'accepted', createdAt: '2026-12-02T11:00:00Z' };
  await writeFile(join(f.dir, 'notify', 'state.json'), JSON.stringify(st));
  const n2 = f.make(); await n2.subscribe({ subscription: c, label: 'iPhone · Safari', kind: 'phone' });
  devs = (await n2.status()).devices; assert.deepEqual(devs.map((d) => d.endpoint), [c.endpoint]);
});

test('a kept alert that never showed is sent again once to the re-registered phone; shown or plain alerts are not', async (t) => {
  const f = await fixture(t); const a = sub(1), b = sub(2);
  await f.n.subscribe({ subscription: a, label: 'iPhone · Safari', kind: 'phone' });
  await f.n.notifyEvent('trade-1', 'people', { title: '🟢 PROFIT', body: 'Dan +$1.27', keep: true });
  await f.n.notifyEvent('chat-1', 'people', { title: 'Gabe', body: 'hi' });
  assert.equal(f.sent.length, 2, 'both went to the old (swapped) subscription');
  f.advance(60e3); await f.n.subscribe({ subscription: b, replaces: a.endpoint });
  assert.equal(f.sent.length, 3, 'only the kept trade alert is re-sent');
  assert.equal(f.sent[2].url, b.endpoint);
  await f.n.subscribe({ subscription: b, replaces: a.endpoint }); assert.equal(f.sent.length, 3, 'not twice');
  f.advance(3 * 3600_000); const c = sub(3); await f.n.subscribe({ subscription: c, replaces: b.endpoint }); assert.equal(f.sent.length, 3, 'older than 2 hours: dropped');
});
