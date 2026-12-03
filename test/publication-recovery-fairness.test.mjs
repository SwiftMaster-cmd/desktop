import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {tools} from '../worker/desktop.mjs';
import {chicagoDay, fingerprint} from '../src/intelligence-heartbeat.mjs';

async function setup(t, count = 11) {
  const f = await heartbeatFixture(), previousFetch = globalThis.fetch;
  globalThis.fetch = f.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const call = (name, args = {}, actor = 'assistant') => callHeartbeat(name, args, f.token, f.env, tools, {actor, caller: 'synthetic-owner'});
  await call('configure_intelligence_heartbeat', {expectedVersion: 0, changes: {enabled: true}, requestId: crypto.randomUUID()}, 'user');
  const root = f.root(), now = new Date().toISOString(), ids = [], originals = [];
  for (let i = 0; i < count; i++) {
    const suffix = String(i).padStart(2, '0'), id = 'uncertain_' + suffix;
    const budgetDay = chicagoDay(new Date(Date.now() - Math.floor(i / 6) * 86400000).toISOString());
    const budget = root.budgets[budgetDay] ??= {reservedCents: 0, reportedMicroDollars: 0, count: 0};
    budget.reservedCents += 5; budget.count++;
    root.jobs[id] = {id, type: 'dashboard', state: 'uncertain', version: 3, attempts: 1,
      priority: 'normal', createdAt: now, nextAttemptAt: now, claimedAt: now,
      providerStarted: true, aiRequestId: 'synthetic-recovery-request-' + suffix,
      reason: 'Synthetic prior submission', notice: 'Submission is uncertain; no automatic replay.',
      references: ['livingContext:priority'], budgetDay, reservedCents: 5};
    const receipt = {id: 'receipt_' + id + '_1', jobId: id, status: 'uncertain',
      finishedAt: now, outputIds: [], sourceReferences: ['livingContext:priority']};
    root.runs.push(receipt); ids.push(id); originals.push(receipt);
  }
  await f.env.BUCKET.put('user-intelligence-heartbeat/' + f.uid + '.json', JSON.stringify(root));
  const accountScope = await fingerprint({purpose: 'heartbeat-account', uid: f.uid});
  const lookups = [], failures = new Set(), read = f.env.BUCKET.get.bind(f.env.BUCKET);
  let onLookup = null;
  f.env.BUCKET.get = async key => {
    if (key.startsWith('ai-runs/' + encodeURIComponent(f.uid) + '/')) {
      lookups.push(key);
      if (onLookup) { const callback = onLookup; onLookup = null; await callback(key); }
      if (failures.has(key)) throw Error('Synthetic receipt storage unavailable.');
    }
    return read(key);
  };
  const keyFor = id => 'ai-runs/' + encodeURIComponent(f.uid) + '/' + f.root().jobs[id].aiRequestId + '.json';
  const seedPublication = async (id, state = 'complete', output = 'synthetic-output-' + id) => {
    const job = f.root().jobs[id], publication = {count: 1, outputIds: [output],
      sourceVersions: {'livingContext:priority': 1}, usage: {input_tokens: 100, output_tokens: 50}};
    await f.env.BUCKET.put(keyFor(id), JSON.stringify({requestId: job.aiRequestId, state,
      ...(state === 'complete' ? publication : {publication})}));
  };
  const tick = (args = {}) => call('run_intelligence_heartbeat', {requestId: crypto.randomUUID(), accountScope, deterministicOnly: true, ...args});
  return {...f, call, tick, ids, originals, lookups, failures, keyFor, seedPublication,
    onLookup(callback) { onLookup = callback; }, jobsBefore: structuredClone(root.jobs),
    budgetBefore: structuredClone(root.budgets), sourcesBefore: JSON.stringify([...f.db])};
}

function assertPreserved(f) {
  const root = f.root();
  for (const original of f.originals) assert.deepEqual(root.runs.find(row => row.id === original.id), original);
  assert.deepEqual(root.budgets, f.budgetBefore);
  assert.equal(JSON.stringify([...f.db]), f.sourcesBefore);
  assert.equal(f.providerCalls, 0);
}

test('bounded rotation visits all eleven uncertain jobs and recovers a late known receipt once', async t => {
  for (const state of ['complete', 'publication-pending']) await t.test(state, async t => {
    const f = await setup(t), target = f.ids.at(-1);
    await f.seedPublication(target, state);
    for (let i = 0; i < 3; i++) {
      const before = f.lookups.length, result = await f.tick();
      assert.equal(result.error, undefined);
      assert.ok(f.lookups.length - before <= 5, 'at most five receipt lookups per tick');
      if (i < 2) assert.equal(f.root().jobs[target].state, 'uncertain');
    }
    assert.equal(new Set(f.lookups).size, 11);
    assert.equal(f.root().jobs[target].state, 'complete');
    for (const id of f.ids.slice(0, -1)) assert.deepEqual(f.root().jobs[id], f.jobsBefore[id]);
    const before = f.root(), quiet = await f.tick();
    assert.equal(quiet.executive.reusedEvidence, true);
    assert.deepEqual(f.root().runs, before.runs);
    assert.deepEqual(f.root().events, before.events);
    assert.equal(f.root().runs.filter(row => row.jobId === target && row.recovered).length, 1);
    assert.equal(Object.hasOwn(await f.call('get_heartbeat_summary'), 'publicationRecoveryCursor'), false);
    assertPreserved(f);
  });
});

test('a failed receipt read advances progress while preserving the explicit error and original uncertain attempts', async t => {
  const f = await setup(t, 6), target = f.ids.at(-1), requestId = crypto.randomUUID();
  f.failures.add(f.keyFor(f.ids[0]));
  await f.seedPublication(target);
  const first = await f.tick({requestId});
  assert.match(first.error, /Synthetic receipt storage unavailable/);
  assert.equal(f.root().jobs[f.ids[0]].state, 'uncertain');
  assert.equal(f.root().publicationRecoveryCursor, f.ids[0]);
  const before = f.lookups.length;
  await f.tick();
  assert.equal(f.lookups.length - before, 5);
  assert.equal(f.root().jobs[target].state, 'complete');
  const cursor = f.root().publicationRecoveryCursor, calls = f.lookups.length;
  const replay = await f.tick({requestId});
  assert.equal(replay.replayed, true);
  assert.match(replay.error, /Synthetic receipt storage unavailable/);
  assert.equal(f.root().publicationRecoveryCursor, cursor);
  assert.equal(f.lookups.length, calls);
  assertPreserved(f);
});

test('completed cursor jobs do not reset the scan; an empty recovery set performs no lookups', async t => {
  const f = await setup(t, 6);
  await f.seedPublication(f.ids[4]);
  await f.tick();
  assert.equal(f.root().publicationRecoveryCursor, f.ids[4]);
  assert.equal(f.root().jobs[f.ids[4]].state, 'complete');
  await f.seedPublication(f.ids[5]);
  const start = f.lookups.length;
  await f.tick();
  assert.equal(f.lookups[start], f.keyFor(f.ids[5]));
  for (const id of f.ids.slice(0, 4)) await f.seedPublication(id);
  await f.tick();
  const before = f.lookups.length, cursor = f.root().publicationRecoveryCursor;
  await f.tick();
  assert.equal(f.lookups.length, before);
  assert.equal(f.root().publicationRecoveryCursor, cursor);
  assertPreserved(f);
});

test('owner pause during a receipt lookup prevents recovery commit and further paused lookups', async t => {
  const f = await setup(t, 1), id = f.ids[0];
  await f.seedPublication(id);
  f.onLookup(async () => {
    await f.call('configure_intelligence_heartbeat', {expectedVersion: f.root().config.version,
      changes: {enabled: false}, requestId: crypto.randomUUID()}, 'user');
  });
  const result = await f.tick();
  assert.ok(result.error);
  assert.deepEqual(f.root().jobs[id], f.jobsBefore[id]);
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 0);
  const calls = f.lookups.length;
  assert.equal((await f.tick()).paused, true);
  assert.equal(f.lookups.length, calls);
  assertPreserved(f);
});

test('late recovery data cannot be attributed to a changed original request identity', async t => {
  const f = await setup(t, 1), id = f.ids[0];
  await f.seedPublication(id, 'complete', 'old-request-output');
  let changedJob;
  f.onLookup(async () => {
    const root = f.root();
    root.jobs[id].aiRequestId = 'synthetic-replacement-request-0000'; root.jobs[id].version++;
    changedJob = structuredClone(root.jobs[id]);
    await f.env.BUCKET.put('user-intelligence-heartbeat/' + f.uid + '.json', JSON.stringify(root));
  });
  await f.tick();
  assert.deepEqual(f.root().jobs[id], changedJob);
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 0);
  await f.seedPublication(id, 'complete', 'replacement-output');
  await f.tick();
  const recovered = f.root().runs.filter(row => row.jobId === id && row.recovered);
  assert.equal(recovered.length, 1);
  assert.deepEqual(recovered[0].outputIds, ['replacement-output']);
  assertPreserved(f);
});

test('an enabled configuration version change during lookup still invalidates recovery commit', async t => {
  const f = await setup(t, 1), id = f.ids[0];
  await f.seedPublication(id);
  f.onLookup(async () => {
    await f.call('configure_intelligence_heartbeat', {expectedVersion: f.root().config.version,
      changes: {interactions: false}, requestId: crypto.randomUUID()}, 'user');
  });
  assert.ok((await f.tick()).error);
  assert.equal(f.root().config.enabled, true);
  assert.deepEqual(f.root().jobs[id], f.jobsBefore[id]);
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 0);
  await f.tick();
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 1);
  assertPreserved(f);
});

test('a changed tick lease is preserved instead of committing an old recovery response', async t => {
  const f = await setup(t, 1), id = f.ids[0];
  await f.seedPublication(id);
  f.onLookup(async () => {
    const root = f.root();
    root.tickLease = {id: 'another-synthetic-tick', expiresAt: new Date(Date.now() + 300000).toISOString()};
    await f.env.BUCKET.put('user-intelligence-heartbeat/' + f.uid + '.json', JSON.stringify(root));
  });
  await assert.rejects(f.tick(), error => error.status === 409);
  assert.equal(f.root().tickLease.id, 'another-synthetic-tick');
  assert.deepEqual(f.root().jobs[id], f.jobsBefore[id]);
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 0);
  const calls = f.lookups.length;
  assert.equal((await f.tick()).busy, true);
  assert.equal(f.lookups.length, calls);
  assertPreserved(f);
});

test('an expired matching tick lease cannot finalize a late receipt', async t => {
  const f = await setup(t, 1), id = f.ids[0];
  await f.seedPublication(id);
  f.onLookup(async () => {
    const root = f.root(); root.tickLease.expiresAt = '2000-01-01T00:00:00.000Z';
    await f.env.BUCKET.put('user-intelligence-heartbeat/' + f.uid + '.json', JSON.stringify(root));
  });
  assert.ok((await f.tick()).error);
  assert.deepEqual(f.root().jobs[id], f.jobsBefore[id]);
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 0);
  await f.tick();
  assert.equal(f.root().runs.filter(row => row.jobId === id && row.recovered).length, 1);
  assertPreserved(f);
});

test('racing and replayed ticks do not double-advance recovery or exceed the existing lookup bound', async t => {
  const f = await setup(t, 6), requestId = crypto.randomUUID(), target = f.ids.at(-1);
  await f.seedPublication(target);
  const results = await Promise.all([f.tick({requestId}), f.tick({requestId})]);
  assert.ok(results.some(result => result.executive));
  assert.equal(f.lookups.length, 5);
  const cursor = f.root().publicationRecoveryCursor;
  assert.equal((await f.tick({requestId})).replayed, true);
  assert.equal(f.lookups.length, 5);
  assert.equal(f.root().publicationRecoveryCursor, cursor);
  await f.tick();
  assert.equal(f.root().jobs[target].state, 'complete');
  assert.equal(f.root().runs.filter(row => row.jobId === target && row.recovered).length, 1);
  assertPreserved(f);
});
