import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNotifier } from '../local-host/notify.mjs';

const m = (uid, category) => ({ uid, category, from: 'Bank <a@b.test>', subject: 'Alert', date: '2026-12-27' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Gmail doorbell: "new" from the IDLE helper forces a scan within seconds instead of waiting 15 minutes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'doorbell-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'notify'), { recursive: true });
  await writeFile(join(dir, 'notify', 'checkins.json'), JSON.stringify({ times: [], session: '2acf2298-05b4-4344-8d59-a8227cca404f' }));
  let clock = new Date(2026, 11, 27, 10, 0).getTime(), items = [m(1, 'bank')], triage = 0, posts = [], spawned = 0, bell;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/local/email/triage')) { triage++; return { ok: true, json: async () => ({ ok: true, items }) }; }
    posts.push(JSON.parse(init?.body ?? '{}')); return { ok: true, status: 201, json: async () => ({}), body: null };
  };
  const emailDoorbell = () => { spawned++; bell = new EventEmitter(); bell.stdout = new PassThrough(); bell.kill = () => bell.emit('close'); return bell; };
  const n = createNotifier({ DATA_DIR: dir }, { fetchImpl, now: () => clock, emailWatch: true, emailDoorbell, ringDelayMs: 10, tickMs: 3600e3, startDelayMs: 3600e3 });
  await n.runEmailWatch(); assert.equal(triage, 1, 'baseline scan');
  n.start(); t.after(() => n.close()); await wait(20);
  assert.equal(spawned, 1, 'doorbell started with the notifier');
  const before = triage; clock += 60e3; items = [m(1, 'bank'), m(2, 'security')];
  bell.stdout.write('ready\n'); bell.stdout.write('new\n'); await wait(80);
  assert.equal(triage, before + 1, 'a ring scans right away (1 minute after the last scan, not 15)');
  assert.ok(posts.some((p) => /Automatic email scan/.test(p.prompt ?? '')), 'the new security mail went to the coach chat');
  clock += 10e3; bell.stdout.write('new\n'); await wait(80);
  assert.equal(triage, before + 1, 'rings closer than 45s apart do not rescan');
});

test("doorbell also calls onMail (used to pull Walmart history when an order email lands)", async () => {
  const { createNotifier } = await import("../local-host/notify.mjs");
  const { EventEmitter } = await import("node:events");
  const { mkdtemp } = await import("node:fs/promises"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "bell-")); let mails = 0; const p = new EventEmitter(); p.stdout = new EventEmitter(); p.kill = () => {};
  const n = createNotifier({ DATA_DIR: dir }, { emailWatch: true, emailDoorbell: () => p, ringDelayMs: 5, startDelayMs: 1e9, tickMs: 1e9, onMail: () => { mails++; } });
  n.start(); p.stdout.emit("data", "ready\nnew\n"); await new Promise((r) => setTimeout(r, 60)); n.close();
  assert.equal(mails, 1);
});
