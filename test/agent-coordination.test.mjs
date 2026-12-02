import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createAgentCoordination } from '../local-host/agent-coordination.mjs';

const moduleUrl = new URL('../local-host/agent-coordination.mjs', import.meta.url).href;
const cli = fileURLToPath(new URL('../local-host/agent-task-cli.mjs', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-agent-coordination-'));
  const dataDir = join(root, 'private'), a = join(root, 'a'), b = join(root, 'b');
  await Promise.all([mkdir(a), mkdir(b)]);
  const coordinator = createAgentCoordination({ dataDir }), extras = [], children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill(); await ended; }
    for (const extra of extras) extra.close(); coordinator.close(); await rm(root, { recursive: true, force: true });
  });
  return { root, dataDir, a, b, coordinator, extras, children };
}
const starts = (coordinator, cwd, extra = {}) => coordinator.start({ provider: 'claude', cwd, mode: 'edit', title: 'Synthetic task', ...extra });

test('independent folders and read-only turns run concurrently; overlapping writes are rejected atomically', async t => {
  const f = await fixture(t), first = starts(f.coordinator, f.a), other = starts(f.coordinator, f.b, { provider: 'codex' });
  const reader = starts(f.coordinator, f.a, { mode: 'read-only', provider: 'codex' });
  assert.equal(f.coordinator.list({ activeOnly: true }).length, 3);
  assert.throws(() => starts(f.coordinator, join(f.a, 'new-folder')), error => error.status === 409 && error.conflicts[0].id === first.id);
  assert.throws(() => starts(f.coordinator, f.root), error => error.status === 409 && error.conflicts.some(task => task.id === other.id));
  f.coordinator.finish(first.id, 'completed', 'Turn ended; result not independently checked.');
  assert.equal(starts(f.coordinator, f.a).status, 'running');
  assert.equal(f.coordinator.get(first.id).outcome, 'turn-ended');
  assert.equal(f.coordinator.get(reader.id).status, 'running');
});

test('symlink aliases and paths for not-yet-created files share one write scope', async t => {
  const f = await fixture(t), alias = join(f.root, 'alias'); await symlink(f.a, alias);
  starts(f.coordinator, f.a);
  assert.throws(() => starts(f.coordinator, join(alias, 'new', 'file')), error => error.status === 409);
  assert.equal(starts(f.coordinator, join(f.root, 'ab')).status, 'running');
});

test('record and browser resources are scoped, additive and conflict across otherwise independent folders', async t => {
  const f = await fixture(t), a = starts(f.coordinator, f.a, { resources: ['record:calendar/events/event-1', 'browser:shared'] });
  const b = starts(f.coordinator, f.b, { provider: 'codex', resources: ['record:calendar/events/event-2'] });
  assert.throws(() => f.coordinator.update(b.id, { resources: ['record:calendar/events'] }), error => error.status === 409);
  assert.throws(() => f.coordinator.update(b.id, { resources: ['browser:shared'] }), error => error.status === 409);
  const updated = f.coordinator.update(a.id, { resources: ['record:contacts/person-1'] });
  assert.ok(updated.resources.some(resource => resource.kind === 'path' && resource.value === f.a));
  assert.ok(updated.resources.some(resource => resource.value === 'calendar/events/event-1'));
  assert.ok(updated.resources.some(resource => resource.value === 'contacts/person-1'));
  const reader = starts(f.coordinator, f.a, { mode: 'read-only' });
  assert.throws(() => f.coordinator.update(reader.id, { resources: ['record:contacts/person-2'] }), error => error.status === 409);
});

test('task capability is never projected and cannot mutate or finish another task', async t => {
  const f = await fixture(t), a = starts(f.coordinator, f.a), b = starts(f.coordinator, f.b);
  const other = createAgentCoordination({ dataDir: f.dataDir }); f.extras.push(other);
  assert.equal(typeof a.token, 'string');
  for (const projected of [JSON.stringify(a), JSON.stringify(other.list()), other.context(a.id), JSON.stringify(other.history(a.id))]) assert.ok(!projected.includes(a.token));
  assert.throws(() => other.update(a.id, { summary: 'Spoofed' }), error => error.status === 403);
  assert.throws(() => other.update(b.id, { summary: 'Spoofed' }, { token: a.token }), error => error.status === 403);
  assert.throws(() => other.finish(b.id, 'completed', '', { token: a.token }), error => error.status === 403);
  const noted = other.update(a.id, { summary: 'Draft created; verification pending.' }, { token: a.token });
  assert.equal(noted.summary, 'Draft created; verification pending.');
  assert.throws(() => f.coordinator.update(a.id, { summary: 'Stale' }, { expectedRevision: 1 }), error => error.status === 409);
  assert.equal(other.history(a.id).length, 2);
});

test('restart preserves live child or launcher claims and interrupts only after both are demonstrably dead', async t => {
  const f = await fixture(t), task = starts(f.coordinator, f.a);
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); f.children.push(child);
  f.coordinator.attachProcess(task.id, child.pid);
  const restarted = createAgentCoordination({ dataDir: f.dataDir }); f.extras.push(restarted);
  assert.deepEqual(restarted.reconcile(), []);
  assert.throws(() => starts(restarted, f.a), error => error.status === 409);
  const ended = once(child, 'exit'); child.kill(); await ended;
  assert.deepEqual(restarted.reconcile(), [], 'a live launcher still owns the post-exit persistence gap');
  const deadOwners = createAgentCoordination({ dataDir: f.dataDir, isOwnerAlive: () => false }); f.extras.push(deadOwners);
  assert.equal(deadOwners.reconcile()[0].id, task.id);
  assert.equal(deadOwners.get(task.id).status, 'interrupted');
  assert.equal(deadOwners.get(task.id).outcome, 'launcher-exited');
  assert.equal(starts(deadOwners, f.a).status, 'running');
});

test('a launcher can persist its final result after the child exits without another host releasing its resource', async t => {
  const f = await fixture(t), task = starts(f.coordinator, f.a);
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }); f.children.push(child);
  f.coordinator.attachProcess(task.id, child.pid);
  const ended = once(child, 'exit'); child.kill(); await ended;
  const observer = createAgentCoordination({ dataDir: f.dataDir }); f.extras.push(observer);
  assert.deepEqual(observer.reconcile(), []);
  assert.throws(() => starts(observer, f.a), error => error.status === 409);
  assert.equal(f.coordinator.finish(task.id, 'completed', 'The final receipt was persisted.').status, 'completed');
  assert.equal(starts(observer, f.a).status, 'running');
});

test('two processes competing for one resource produce exactly one owner', async t => {
  const probe = spawnSync(process.execPath, ['-e', 'process.stdout.write("probe")'], { encoding: 'utf8' });
  if (probe.error?.code === 'EPERM') { t.skip('This sandbox denies nested Node subprocess stdio; cross-process arbitration must be checked on the host.'); return; }
  const f = await fixture(t);
  const script = 'import {createAgentCoordination} from ' + JSON.stringify(moduleUrl) + '; const c=createAgentCoordination({dataDir:process.env.COORD_TEST_DATA}); try { const task=c.start({provider:process.env.COORD_TEST_PROVIDER,cwd:process.env.COORD_TEST_CWD,mode:"edit"}); console.log(JSON.stringify({ok:true,id:task.id})); setInterval(()=>{},1000); } catch(e) {console.log(JSON.stringify({ok:false,status:e.status}));c.close();}';
  const launch = provider => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, COORD_TEST_DATA: f.dataDir, COORD_TEST_CWD: f.a, COORD_TEST_PROVIDER: provider }, stdio: ['ignore', 'pipe', 'pipe'] });
    f.children.push(child); let text = '', errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    child.stdout.on('data', chunk => { text += chunk; if (text.includes('\n')) { try { resolve({ child, value: JSON.parse(text.split('\n')[0]) }); } catch (error) { reject(error); } } });
    child.on('error', reject); child.on('exit', () => { if (!text) reject(Error(errors)); });
  });
  const runs = await Promise.all([launch('claude'), launch('codex')]);
  assert.equal(runs.filter(run => run.value.ok).length, 1);
  assert.equal(runs.find(run => !run.value.ok).value.status, 409);
  assert.equal(f.coordinator.list({ activeOnly: true }).length, 1);
});

test('CLI notes and claims only its own task and leaves other histories untouched', async t => {
  const f = await fixture(t), a = starts(f.coordinator, f.a), b = starts(f.coordinator, f.b);
  const run = (args, extra = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, DESKTOP_COORDINATION_DATA: f.dataDir, DESKTOP_TASK_ID: a.id, DESKTOP_TASK_TOKEN: a.token, ...extra } });
  assert.equal(run(['note', 'Synthetic progress']).status, 0);
  assert.equal(f.coordinator.get(a.id).summary, 'Synthetic progress');
  assert.equal(run(['claim', 'record:calendar/events/event-3']).status, 0);
  assert.equal(run(['note', 'Spoofed'], { DESKTOP_TASK_ID: b.id }).status, 1);
  assert.equal(f.coordinator.get(b.id).summary, '');
  const listed = run(['list']); assert.equal(listed.status, 0); assert.ok(!listed.stdout.includes(a.token));
  const conflicted = run(['claim', 'path:' + f.b]); assert.equal(conflicted.status, 3);
});
