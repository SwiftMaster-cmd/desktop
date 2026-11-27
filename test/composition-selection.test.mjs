import test from 'node:test';
import assert from 'node:assert/strict';
import {compositionSelection, compositionOutputSelection} from '../src/composition-selection.mjs';
import {compositionFixture} from '../scripts/qa/composition-fixture.mjs';
import {tools} from '../worker/desktop.mjs';
import {callCompositions} from '../worker/compositions.mjs';

const request = () => crypto.randomUUID();
function fixture(t) {
  const f = compositionFixture(), previous = globalThis.fetch;
  globalThis.fetch = f.fetch;
  t.after(() => { globalThis.fetch = previous; });
  f.call = (name, args, options = {}) => callCompositions(name, args, f.token, f.env, tools, {caller: 'fixture', ...options});
  f.run = (inputs = {}, requestId = request()) => f.call('execute_composition', {compositionId: 'engagement', expectedVersion: 1, inputs, requestId});
  f.current = () => f.call('get_composition', {compositionId: 'engagement'});
  return f;
}

test('selection matching distinguishes changed people, settings and modes from legacy and general output', () => {
  const scope = compositionSelection({});
  assert.deepEqual(scope, {mode: 'engage', environmentKind: 'work', environmentId: null, contactId: null});
  const output = {contextScope: scope};
  assert.equal(compositionOutputSelection(output, {}), 'matching');
  for (const selection of [{mode: 'reflect'}, {mode: 'rest'}, {mode: 'vent'}, {environmentKind: 'home'}, {environmentId: 'work'}, {contactId: 'person'}]) {
    assert.equal(compositionOutputSelection(output, selection), 'different');
  }
  assert.equal(compositionOutputSelection({}, {}), 'unknown');
  assert.equal(compositionOutputSelection({contextScope: null}, {contactId: 'person'}), 'general');
  for (const invalid of [null, [], {mode: 'invented'}, {environmentKind: 'invented'}, {contactId: '../other'}, {contactId: {}}]) {
    assert.equal(compositionSelection(invalid), undefined);
    assert.equal(compositionOutputSelection({contextScope: invalid}, {}), invalid === null ? 'general' : 'unknown');
  }
});

test('refresh persists actual effective inputs, not the caller’s conflicting environment label', async t => {
  const f = fixture(t);
  const result = await f.run({environmentId: 'work', environmentKind: 'home', contactId: 'person', mode: 'reflect'});
  assert.equal(result.execution.status, 'succeeded');
  assert.equal(result.execution.inputs.environmentKind, 'work');
  const current = await f.current();
  for (const output of current.outputs.filter(output => output.status === 'active')) {
    assert.deepEqual(output.contextScope, {mode: 'reflect', environmentKind: 'work', environmentId: 'work', contactId: 'person'});
    assert.equal(compositionOutputSelection(output, {mode: 'reflect', environmentKind: 'work', environmentId: 'work', contactId: 'person'}), 'matching');
    assert.equal(compositionOutputSelection(output, {mode: 'reflect', environmentKind: 'work', environmentId: 'work', contactId: 'someone-else'}), 'different');
  }
  assert.ok(f.calls.every(call => call.method === 'GET'), 'only the composition receipt is written; no source/task mutation');
});

test('changing selection records a new output revision and preserves its previous scope and feedback', async t => {
  const f = fixture(t); await f.run();
  let output = (await f.current()).outputs.find(output => output.id === 'your-footing');
  await f.call('record_composition_feedback', {compositionId: 'engagement', outputId: output.id, expectedVersion: output.version, value: 'useful', requestId: request()});
  await f.run({environmentKind: 'home'});
  output = (await f.current()).outputs.find(output => output.id === 'your-footing');
  assert.equal(output.contextScope.environmentKind, 'home');
  assert.equal(output.feedback.value, 'useful');
  const history = await f.call('get_composition_history', {compositionId: 'engagement', outputId: output.id});
  assert.equal(history.records[0].contextScope.environmentKind, 'home');
  assert.equal(history.records.at(-1).contextScope.environmentKind, 'work');
  assert.ok(history.records[0].version > history.records.at(-1).version);
});

test('owner corrections retain their original person/setting scope through later refreshes', async t => {
  const f = fixture(t); await f.run({contactId: 'person'});
  const output = (await f.current()).outputs.find(output => output.id === 'harvest-experience');
  await f.call('record_composition_feedback', {compositionId: 'engagement', outputId: output.id, expectedVersion: output.version, value: 'correction', correction: 'My correction belongs to the original selection.', requestId: request()}, {actor: 'user'});
  await f.run({environmentKind: 'home'});
  const protectedOutput = (await f.current()).outputs.find(item => item.id === output.id);
  assert.equal(protectedOutput.userLocked, true);
  assert.equal(protectedOutput.contextScope.contactId, 'person');
  assert.equal(protectedOutput.summary, 'My correction belongs to the original selection.');
  assert.equal(compositionOutputSelection(protectedOutput, {environmentKind: 'home'}), 'different');
});

test('failed refresh preserves previous input provenance without relabeling old suggestions', async t => {
  const f = fixture(t); await f.run();
  f.unavailable.add('user-context/' + f.uid);
  const result = await f.run({environmentKind: 'home'});
  assert.equal(result.execution.status, 'failed');
  assert.equal(result.execution.inputs.environmentKind, 'home');
  const current = await f.current();
  assert.ok(current.outputs.every(output => output.contextScope.environmentKind === 'work'));
  assert.equal(compositionOutputSelection(current.outputs[0], {environmentKind: 'home'}), 'different');
});

test('legacy generated output remains unknown until refreshed; old history is not rewritten', async t => {
  const f = fixture(t); await f.run();
  const key = 'user-compositions/' + f.uid + '.json', stored = f.env.BUCKET.objects.get(key);
  const archive = JSON.parse(stored.body);
  for (const output of Object.values(archive.outputs.engagement)) delete output.contextScope;
  for (const revisions of Object.values(archive.outputRevisions.engagement)) for (const output of revisions) delete output.contextScope;
  stored.body = JSON.stringify(archive);
  assert.ok((await f.current()).outputs.every(output => compositionOutputSelection(output, {}) === 'unknown'));
  await f.run();
  const output = (await f.current()).outputs.find(output => output.id === 'your-footing');
  assert.equal(compositionOutputSelection(output, {}), 'matching');
  const history = await f.call('get_composition_history', {compositionId: 'engagement', outputId: output.id});
  assert.equal(compositionOutputSelection(history.records.at(-1), {}), 'unknown');
});

test('replayed refresh cannot relabel its output, and new standalone publications are explicitly general', async t => {
  const f = fixture(t), id = request(); await f.run({}, id);
  assert.equal((await f.run({}, id)).replayed, true);
  await assert.rejects(f.run({environmentKind: 'home'}, id), error => error.status === 409);
  await f.call('publish_composition_output', {compositionId: 'engagement', expectedVersion: 1, expectedOutputVersion: 0, expectedSourceVersions: {}, output: {id: 'general', title: 'A general possibility', summary: 'An optional, unscoped suggestion.', knowledgeType: 'recommendation', sourceReferences: []}, requestId: request()});
  const output = (await f.current()).outputs.find(output => output.id === 'general');
  assert.equal(output.contextScope, null);
  assert.equal(compositionOutputSelection(output, {contactId: 'person'}), 'general');
});
