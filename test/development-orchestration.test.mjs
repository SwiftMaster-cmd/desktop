import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyOrchestration, mutateOrchestration, isApprovalCurrent, validateStageResult, validateOrchestrationSnapshot } from '../src/development-orchestration.mjs';

const configuration = {
  sequence: [{ type: 'P', agent: 'claude' }, { type: 'E', agent: 'codex' }, { type: 'R', agent: 'claude' }],
  maxCycles: 2, maxStages: 6, maxDurationMs: 3600000, stageTimeoutMs: 900000,
  maxParallelObjectives: 2, providerCallLimits: { codex: 2, claude: 4 }, maxReportedCostCents: null,
};
async function fixture() {
  let state = emptyOrchestration(), count = 0;
  async function command(action, payload = {}, options) {
    const result = await mutateOrchestration(state, { action, expectedVersion: state.version, requestId: 'request_' + ++count, ...payload }, options);
    state = result.state; return result.result;
  }
  const vision = await command('createVision', { title: 'Reliable development', description: 'Deliver verified capabilities.' });
  const project = await command('createProject', { visionId: vision.id, title: 'Independent agents' });
  const propose = (title = 'Add task ownership', extra = {}) => command('proposeObjective', {
    projectId: project.id, title, description: 'Protect independent agent work.', repoPath: '/project',
    acceptanceCriteria: [{ id: 'suite', kind: 'command', description: 'Ownership suite passes', command: ['node','--test','test/ownership.test.mjs'] }], ...extra,
  });
  return { command, propose, vision, project, get state() { return state; } };
}

test('discussion, proposal and owner approval remain distinct; arbitrary role assignments are supported', async () => {
  const f = await fixture(), objective = await f.propose();
  assert.equal(f.vision.status, 'discussion'); assert.equal(objective.status, 'proposed'); assert.equal(isApprovalCurrent(objective), false); assert.equal(f.state.runs.length, 0);
  await f.command('configureObjective', { id: objective.id, config: configuration });
  const approved = await f.command('approveObjective', { id: objective.id });
  assert.equal(approved.status, 'approved'); assert.equal(isApprovalCurrent(approved), true); assert.match(approved.approval.scopeHash, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(approved.config.sequence, configuration.sequence); assert.equal(f.state.runs.length, 0, 'approval never spawns a run');
});

test('scope or configuration edits invalidate approval while execution status does not', async () => {
  const f = await fixture(), objective = await f.propose();
  await f.command('configureObjective', { id: objective.id, config: configuration });
  const approved = await f.command('approveObjective', { id: objective.id });
  assert.equal(isApprovalCurrent({ ...approved, status: 'running', implementationStatus: 'implemented', verificationStatus: 'pending', lastRunId: 'run_a' }), true);
  assert.equal(isApprovalCurrent({ ...approved, repoPath: '/another-project' }), false);
  const previous = structuredClone(f.state);
  const changed = await f.command('updateObjective', { id: objective.id, changes: { requiredChanges: ['Also change the database'] } });
  assert.equal(changed.planVersion, approved.planVersion + 1); assert.equal(changed.approval, null); assert.equal(changed.status, 'proposed');
  assert.equal(previous.objectives[0].approval.scopeHash, approved.approval.scopeHash, 'previous snapshots remain immutable');
});

test('stable request IDs replay exact results and reject changed or stale commands', async () => {
  const state = emptyOrchestration(), command = { action: 'createVision', title: 'One vision', expectedVersion: 0, requestId: 'stable_request' };
  const first = await mutateOrchestration(state, command), replay = await mutateOrchestration(first.state, command);
  assert.equal(replay.replayed, true); assert.deepEqual(replay.result, first.result); assert.equal(replay.state.version, 1); assert.equal(state.visions.length, 0);
  await assert.rejects(mutateOrchestration(first.state, { ...command, title: 'Different vision' }), error => error.status === 409);
  await assert.rejects(mutateOrchestration(first.state, { ...command, requestId: 'different_request' }), error => error.status === 409);
  await assert.rejects(mutateOrchestration(first.state, { action: 'createVision', title: 'A', expectedVersion: 1, requestId: 'bad_fields', approved: true }), error => error.status === 400);
});

test('dependencies form a validated DAG across projects and missing prerequisites are rejected', async () => {
  const f = await fixture(), first = await f.propose('First'), second = await f.propose('Second', { dependencies: [first.id] });
  await assert.rejects(f.command('updateObjective', { id: first.id, changes: { dependencies: [second.id] } }), error => error.status === 400 && /cycle/.test(error.message));
  await assert.rejects(f.propose('Missing', { dependencies: ['objective_missing'] }), error => error.status === 400);
  await assert.rejects(f.propose('Invalid', { dependencies: 'objective_missing' }), error => error.status === 400);
  assert.equal(f.state.objectives.length, 2); assert.deepEqual(f.state.objectives[0].dependencies, []);
});

test('workers cannot approve or rewrite objectives; owner run reports cannot impersonate engine receipts', async () => {
  const f = await fixture(), objective = await f.propose();
  await assert.rejects(f.command('approveObjective', { id: objective.id }, { actor: 'worker' }), error => error.status === 403);
  await assert.rejects(f.command('recordRun', { run: { id: 'run_one', objectiveId: objective.id, status: 'completed' } }), error => error.status === 403);
  const recorded = await f.command('recordRun', { run: { id: 'run_one', objectiveId: objective.id, status: 'completed', stages: [], acceptance: { status: 'passed' } } }, { actor: 'worker' });
  assert.equal(recorded.id, 'run_one'); assert.equal(f.state.objectives[0].verificationStatus, 'pending'); assert.equal(f.state.objectives[0].status, 'proposed');
  await assert.rejects(f.command('recordRun', { run: { id: 'run_other', objectiveId: objective.id, approval: { approvedBy: 'owner' } } }, { actor: 'worker' }), error => error.status === 400);
});

test('approval requires explicit repository, checks and bounded allocation; unsafe acceptance paths are rejected', async () => {
  const f = await fixture(), objective = await f.propose('No checks', { acceptanceCriteria: [] });
  await f.command('configureObjective', { id: objective.id, config: configuration });
  await assert.rejects(f.command('approveObjective', { id: objective.id }), error => error.status === 400);
  for (const path of ['/outside/file','../outside','nested/../../outside']) await assert.rejects(f.propose('Unsafe file', { acceptanceCriteria: [{ id: 'file', kind: 'file', description: 'Exists', path }] }), error => error.status === 400);
  await assert.rejects(f.command('configureObjective', { id: objective.id, config: { ...configuration, maxCycles: 0 } }), error => error.status === 400);
  await assert.rejects(f.command('configureObjective', { id: objective.id, config: { ...configuration, providerCallLimits: { claude: 0, codex: 2 } } }), error => error.status === 400);
  const changes = { acceptanceCriteria: [{ id: 'manual', kind: 'manual', description: 'Owner reviews accessibility' }] };
  await f.command('updateObjective', { id: objective.id, changes }); assert.equal((await f.command('approveObjective', { id: objective.id })).status, 'approved');
});

test('stage contracts preserve unknown resources and never treat model test reports as verification', () => {
  const result = { workPerformed: 'Implemented a candidate.', discoveries: [], decisions: [], changes: ['a.mjs'], tests: [{ command: 'npm test', passed: true, source: 'model-report' }], unresolvedIssues: [], resources: { measured: null, estimated: { estimatedTokens: null, basis: 'Provider does not expose allowance' } }, recommendedNextAction: 'review' };
  assert.equal(validateStageResult(result), result); assert.equal(result.resources.measured, null);
  assert.throws(() => validateStageResult({ ...result, acceptancePassed: true }), error => error.status === 400);
  assert.throws(() => validateStageResult({ ...result, resources: { estimated: null } }), error => error.status === 400);
  assert.throws(() => validateStageResult({ ...result, resources: { measured: { inputTokens: -1 }, estimated: null } }), error => error.status === 400);
  assert.throws(() => validateStageResult({ ...result, resources: { measured: { cost: Infinity }, estimated: null } }), error => error.status === 400);
});

test('snapshots retain history, validate hierarchy and reject mismatched approval scopes', async () => {
  const f = await fixture(), objective = await f.propose();
  await f.command('configureObjective', { id: objective.id, config: configuration }); await f.command('approveObjective', { id: objective.id });
  assert.equal(validateOrchestrationSnapshot(f.state), f.state); assert.equal(f.state.events.length, f.state.version);
  const tampered = structuredClone(f.state); tampered.objectives[0].config.maxCycles++;
  assert.throws(() => validateOrchestrationSnapshot(tampered), error => error.status === 400);
  const bad = structuredClone(f.state); bad.projects[0].visionId = 'missing'; assert.throws(() => validateOrchestrationSnapshot(bad), error => error.status === 400);
  const exhausted = structuredClone(f.state); exhausted.events = Array.from({ length: 20001 }, (_, sequence) => ({ sequence }));
  assert.throws(() => validateOrchestrationSnapshot(exhausted), error => error.status === 413);
});
