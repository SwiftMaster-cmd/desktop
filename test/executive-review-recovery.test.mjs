import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {tools} from '../worker/desktop.mjs';
import {chicagoDay, fingerprint} from '../src/intelligence-heartbeat.mjs';

async function setup(t) {
  const f = await heartbeatFixture(), previousFetch = globalThis.fetch;
  globalThis.fetch = f.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const call = (name, args = {}, actor = 'assistant') => callHeartbeat(name, args, f.token, f.env, tools, {actor, caller: 'synthetic-owner'});
  await call('configure_intelligence_heartbeat', {expectedVersion: 0, changes: {enabled: true}, requestId: crypto.randomUUID()}, 'user');
  const archive = f.db.get('user-intelligence/' + f.uid).value;
  const original = archive.insights['fixture-radar'];
  archive.insights = {stale: {...original, id: 'stale', source_versions: {'livingContext:priority': 0}, userLocked: true}};
  const accountScope = await fingerprint({purpose: 'heartbeat-account', uid: f.uid});
  const tick = () => call('run_intelligence_heartbeat', {requestId: crypto.randomUUID(), accountScope, deterministicOnly: true});
  await tick();
  const root = f.root(), job = Object.values(root.jobs).find(row => row.executiveManaged);
  assert.ok(job, 'the real coordinator must create the stale-review identity');
  const now = new Date().toISOString(), day = chicagoDay(now);
  Object.assign(job, {state: 'uncertain', version: job.version + 1, attempts: 1,
    providerStarted: true, aiRequestId: 'heartbeat-' + job.id + '-1',
    claimedAt: now, budgetDay: day, reservedCents: 5,
    notice: 'Synthetic provider submission is uncertain. Do not resend.',
    failure: 'Synthetic response was lost after submission.'});
  root.budgets[day] = {reservedCents: 5, reportedMicroDollars: 0, count: 1};
  const originalReceipt = {id: 'receipt_' + job.id + '_1', jobId: job.id, status: 'uncertain',
    finishedAt: now, sourceReferences: ['livingContext:priority'], outputIds: [], notice: job.notice};
  root.runs.push(originalReceipt);
  await f.env.BUCKET.put('user-intelligence-heartbeat/' + f.uid + '.json', JSON.stringify(root));
  return {...f, call, tick, archive, job: structuredClone(job), originalReceipt,
    originalSources: JSON.stringify([...f.db]), originalBudget: structuredClone(root.budgets),
    aiRunKey: 'ai-runs/' + encodeURIComponent(f.uid) + '/' + job.aiRequestId + '.json'};
}

test('matching stale review preserves uncertain submission identity, versions, history and reservation across quiet ticks', async t => {
  const f = await setup(t);
  await f.tick();
  const first = f.root();
  assert.deepEqual(first.jobs[f.job.id], f.job);
  assert.equal(first.executive.deferred.find(row => row.jobId === f.job.id).reason, f.job.notice);
  assert.deepEqual(first.executive.unresolvedReferences, ['insight:stale']);
  assert.ok(!first.executive.orderedIds.includes(f.job.id));
  const second = await f.tick(), after = f.root();
  assert.equal(second.executive.reusedEvidence, true);
  assert.deepEqual(after.jobs[f.job.id], f.job);
  assert.deepEqual(after.runs, first.runs);
  assert.deepEqual(after.events, first.events);
  assert.deepEqual(after.runs.find(row => row.id === f.originalReceipt.id), f.originalReceipt);
  assert.deepEqual(after.budgets, f.originalBudget);
  assert.equal(JSON.stringify([...f.db]), f.originalSources);
  assert.equal(f.providerCalls, 0);
});

test('a publication receipt arriving after an unresolved tick is recovered exactly once without another provider call', async t => {
  for (const state of ['complete', 'publication-pending']) await t.test(state, async t => {
    const f = await setup(t);
    await f.tick(); // No durable publication is visible yet; this must remain recoverable.
    const publication = {count: 1, outputIds: ['synthetic-published-output'],
      sourceVersions: {'livingContext:priority': 1}, usage: {input_tokens: 100, output_tokens: 50}};
    const run = {requestId: f.job.aiRequestId, state,
      ...(state === 'complete' ? publication : {publication})};
    await f.env.BUCKET.put(f.aiRunKey, JSON.stringify(run));
    await f.tick();
    const after = f.root(), recovered = after.runs.filter(row => row.jobId === f.job.id && row.recovered);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].status, 'complete');
    assert.equal(recovered[0].id, f.originalReceipt.id + '_recovered');
    assert.deepEqual(recovered[0].outputIds, publication.outputIds);
    assert.deepEqual(recovered[0].sourceVersions, publication.sourceVersions);
    assert.deepEqual(recovered[0].usage, publication.usage);
    assert.deepEqual(after.runs.find(row => row.id === f.originalReceipt.id), f.originalReceipt);
    assert.equal(after.jobs[f.job.id].state, 'deferred', 'recovered generic generation does not resolve the original stale insight');
    assert.deepEqual(after.jobs[f.job.id].unresolvedReferences, ['insight:stale']);
    await f.tick();
    assert.equal(f.root().runs.filter(row => row.jobId === f.job.id && row.recovered).length, 1);
    assert.deepEqual(f.root().budgets, f.originalBudget);
    assert.equal(JSON.stringify([...f.db]), f.originalSources);
    assert.equal(f.providerCalls, 0);
    assert.equal((await (await f.env.BUCKET.get(f.aiRunKey)).json()).state, 'complete');
  });
});

test('changed or resolved dependency sets never close an uncertain original submission', async t => {
  for (const change of ['changed', 'resolved']) await t.test(change, async t => {
    const f = await setup(t);
    if (change === 'changed') f.archive.insights.additional = {...f.archive.insights.stale, id: 'additional'};
    else { f.archive.insights.stale.source_versions['livingContext:priority'] = 1; f.archive.insights.stale.version++; }
    const expectedSources = JSON.stringify([...f.db]);
    await f.tick();
    const after = f.root();
    assert.deepEqual(after.jobs[f.job.id], f.job);
    assert.equal(after.executive.unresolvedReferences.length, change === 'changed' ? 2 : 0);
    assert.deepEqual(after.runs.find(row => row.id === f.originalReceipt.id), f.originalReceipt);
    assert.equal(JSON.stringify([...f.db]), expectedSources);
    assert.deepEqual(after.budgets, f.originalBudget);
    assert.equal(f.providerCalls, 0);
  });
});
