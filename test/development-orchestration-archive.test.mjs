import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyOrchestration, mutateOrchestration } from '../src/development-orchestration.mjs';
import { getOrchestrationArchive, applyOrchestrationArchive } from '../worker/development-orchestration.mjs';
import { callDevelopment, developmentTools } from '../worker/development.mjs';

const root = () => ({ format: 'desktop-development', schemaVersion: 1, items: {}, revisions: {}, operations: {}, reviewConfig: { enabled: false, mode: 'review', version: 1 } });
const args = (snapshot, expectedVersion = 0, requestId = 'archive_request_0001') => ({ sourceId: 'local-desktop', snapshot, expectedVersion, requestId });
async function nextSnapshot(state = emptyOrchestration(), title = 'Build useful capabilities') {
  return (await mutateOrchestration(state, { action: 'createVision', title, requestId: 'vision_request_' + (state.version + 1), expectedVersion: state.version })).state;
}

test('the private Development archive records laptop evidence without changing existing authorization or proposals', async () => {
  const previous = root(), snapshot = await nextSnapshot(), result = await applyOrchestrationArchive(previous, args(snapshot), { actor: 'user' });
  assert.equal(previous.orchestrationArchives, undefined); assert.equal(result.archive.version, 1); assert.deepEqual(result.archive.snapshot, snapshot);
  assert.deepEqual(result.root.reviewConfig, previous.reviewConfig); assert.deepEqual(result.root.items, {}); assert.equal(result.archive.executionAuthority, 'none');
  assert.match(result.archive.notice, /does not.*execute/i); assert.equal(result.archive.history.length, 1); assert.deepEqual(getOrchestrationArchive(root(), { sourceId: 'another-source' }).snapshot, null);
  assert.equal(result.root.orchestrationArchives['local-desktop'].revisions.length, 0);
});

test('only owner website writes are accepted; snapshot payloads cannot become execution requests', async () => {
  const snapshot = await nextSnapshot();
  await assert.rejects(applyOrchestrationArchive(root(), args(snapshot)), error => error.status === 403);
  await assert.rejects(applyOrchestrationArchive(root(), { ...args(snapshot), runNow: true }, { actor: 'user' }), error => error.status === 400);
  await assert.rejects(applyOrchestrationArchive(root(), args({ ...snapshot, schema: 9 }), { actor: 'user' }), error => error.status === 400);
  for (const sourceId of ['__proto__','../account','a/b','']) await assert.rejects(applyOrchestrationArchive(root(), { ...args(snapshot), sourceId }, { actor: 'user' }), error => error.status === 400);
});

test('snapshot synchronization has stable retries, optimistic versions and monotonic source versions', async () => {
  const snapshot = await nextSnapshot(), first = await applyOrchestrationArchive(root(), args(snapshot), { actor: 'user' });
  const replay = await applyOrchestrationArchive(first.root, args(snapshot), { actor: 'user' });
  assert.equal(replay.replayed, true); assert.equal(replay.archive.version, 1); assert.equal(replay.root, first.root);
  await assert.rejects(applyOrchestrationArchive(first.root, args(await nextSnapshot(snapshot), 0, 'archive_request_0002'), { actor: 'user' }), error => error.status === 409);
  await assert.rejects(applyOrchestrationArchive(first.root, args(snapshot, 1, 'archive_request_0002'), { actor: 'user' }), error => error.status === 409);
  await assert.rejects(applyOrchestrationArchive(first.root, args(await nextSnapshot(snapshot), 1), { actor: 'user' }), error => error.status === 409);
});

test('previous snapshots and evidence remain immutable instead of being silently replaced or truncated', async () => {
  const one = await nextSnapshot(), first = await applyOrchestrationArchive(root(), args(one), { actor: 'user' });
  const two = await nextSnapshot(one, 'Second vision'), second = await applyOrchestrationArchive(first.root, args(two, 1, 'archive_request_0002'), { actor: 'user' });
  const archive = second.root.orchestrationArchives['local-desktop'];
  assert.equal(archive.version, 2); assert.deepEqual(archive.revisions[0].snapshot, one); assert.deepEqual(archive.snapshot, two);
  assert.deepEqual(second.archive.history.map(item => item.snapshotVersion), [1,2]); assert.deepEqual(first.root.orchestrationArchives['local-desktop'].snapshot, one);
  assert.equal(second.archive.history[0].snapshot, undefined, 'the summary read does not duplicate entire older private snapshots');
});

function bucket() {
  const rows = new Map(); let sequence = 0, puts = 0, reject = false;
  return {
    rows, get puts() { return puts; }, set reject(value) { reject = value; },
    async get(key) { const row = rows.get(key); return row ? { etag: row.etag, json: async () => structuredClone(row.value) } : null; },
    async put(key, body, options) {
      puts++; const current = rows.get(key), condition = options.onlyIf;
      const none = condition instanceof Headers ? condition.get('If-None-Match') : null;
      if (reject || none === '*' && current || condition.etagMatches && condition.etagMatches !== current?.etag) return null;
      const row = { etag: 'etag_' + ++sequence, value: JSON.parse(body) }; rows.set(key, row); return { etag: row.etag };
    },
  };
}

test('existing Development dispatch keeps Firebase account isolation and ETag compare-and-swap protections', async () => {
  const storage = bucket(), env = { BUCKET: storage }, snapshot = await nextSnapshot();
  const saved = await callDevelopment('record_orchestration_snapshot', args(snapshot), { user_id: 'account-a' }, env, [], 'user');
  assert.equal(saved.version, 1); assert.equal(storage.puts, 1);
  const separate = await callDevelopment('get_orchestration_archive', { sourceId: 'local-desktop' }, { user_id: 'account-b' }, env, []);
  assert.equal(separate.snapshot, null);
  assert.equal((await callDevelopment('get_orchestration_archive', { sourceId: 'local-desktop' }, { user_id: 'account-a' }, env, [])).snapshot.version, 1);
  await callDevelopment('record_orchestration_snapshot', args(snapshot), { user_id: 'account-a' }, env, [], 'user'); assert.equal(storage.puts, 1, 'retry does not write another revision');
  storage.reject = true;
  await assert.rejects(callDevelopment('record_orchestration_snapshot', args(await nextSnapshot(snapshot), 1, 'archive_request_0002'), { user_id: 'account-a' }, env, [], 'user'), error => error.status === 409);
  assert.equal(storage.rows.get('user-development/account-a.json').value.orchestrationArchives['local-desktop'].version, 1);
  assert.equal(developmentTools.find(tool => tool.name === 'get_orchestration_archive').annotations.readOnlyHint, true);
  assert.equal(developmentTools.find(tool => tool.name === 'record_orchestration_snapshot').annotations.readOnlyHint, false);
});
