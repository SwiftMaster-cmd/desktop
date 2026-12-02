import test from 'node:test';
import assert from 'node:assert/strict';
import { mountDevelopmentOrchestration, parseOrchestrationSequence } from '../public/development-orchestration.mjs';

class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.value = ''; this.hidden = false; this.disabled = false; this.open = false; this.ownText = ''; this.parentElement = null;
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
  replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.ownText = ''; this.append(...children); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(name, fn) { this.events[name] = fn; }
  showModal() { this.open = true; }
  close() { if (this.open) { this.open = false; this.events.close?.(); } }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null; }
  querySelectorAll(selector) { const tags = selector.split(','); return walk(this).slice(1).filter(node => tags.includes(node.tagName)); }
  get isConnected() { return !!this.parentElement || this.tagName === 'root'; }
  set textContent(value) { this.ownText = String(value ?? ''); for (const child of this.children) child.parentElement = null; this.children = []; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(' '); }
}
const walk = node => [node, ...node.children.flatMap(walk)];
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const config = () => ({ sequence: [{ type: 'P', agent: 'codex' }, { type: 'E', agent: 'claude' }], maxCycles: 2, maxStages: 6, maxDurationMs: 3600000, stageTimeoutMs: 900000, maxParallelObjectives: 1, providerCallLimits: { codex: 6, claude: 6 }, maxReportedCostCents: null });
function state() {
  return { schema: 1, version: 3, preferences: { speed: 2, quality: 5, resourceEfficiency: 5 }, visions: [{ id: 'v1', title: 'Synthetic vision' }], projects: [{ id: 'p1', visionId: 'v1', title: 'Synthetic project' }], objectives: [{ id: 'o1', projectId: 'p1', title: 'Synthetic objective', description: 'Implement a bounded change', intendedOutcome: 'A verified result', repoPath: '/synthetic/repo', planVersion: 1, status: 'proposed', currentCapabilities: ['Existing feature'], requiredChanges: ['Required change'], affectedSystems: ['Synthetic system'], dependencies: [], acceptanceCriteria: [{ id: 'c1', description: 'Tests succeed', kind: 'command', command: ['node', 'test.mjs'] }], config: config() }], runs: [], events: [] };
}
async function fixture(t, { initial = state(), handle, api } = {}) {
  const original = globalThis.document; globalThis.document = { createElement: tag => new Element(tag) };
  const root = new Element('root'), calls = [], archiveCalls = []; let value = structuredClone(initial);
  const response = () => ({ state: structuredClone(value), runtime: { available: true, activeRunIds: value.runs.filter(run => run.status === 'running').map(run => run.id) }, recommendations: { o1: { sequence: config().sequence, rationale: ['Keep allocations bounded'] } } });
  const request = async (path, options = {}) => {
    calls.push({ path, ...structuredClone(options) });
    if (handle) { const handled = await handle(path, options); if (handled !== undefined) return handled; }
    if (path === '/state') return response();
    if (path === '/command') {
      const { action, ...payload } = options.body;
      if (action === 'approveObjective') Object.assign(value.objectives[0], { status: 'approved', approval: { planVersion: value.objectives[0].planVersion } });
      else if (action === 'configureObjective') { value.objectives[0].config = payload.config; value.objectives[0].status = 'proposed'; delete value.objectives[0].approval; }
      else if (action === 'setPreferences') value.preferences = payload.preferences;
      else if (action === 'proposeObjective') value.objectives.push({ id: 'o2', ...payload, status: 'proposed' });
      value.version++; return response();
    }
    if (path === '/run') { value.runs.push({ id: 'r1', objectiveId: options.body.objectiveId, status: 'running', startedAt: '2026-12-02T01:00:00Z', stages: [] }); value.version++; return response(); }
    if (path === '/control') {
      const run = value.runs.find(run => run.id === options.body.runId);
      if (options.body.action === 'attestAcceptance') Object.assign(run.acceptance.checks.find(check => check.id === options.body.criterionId), { status: 'passed', verified: true, source: 'owner-attestation', evidence: options.body.evidence });
      else run.status = options.body.action === 'pause' ? 'paused' : options.body.action === 'resume' ? 'running' : 'cancelled';
      value.version++; return response();
    }
    if (path.startsWith('/history')) return { run: value.runs[0], events: [{ type: 'stage-completed', at: '2026-12-02T01:01:00Z', summary: 'Verified synthetic receipt' }] };
    throw Error('Unexpected request ' + path);
  };
  const apiRequest = async (path, options) => { archiveCalls.push({ path, options }); return api ? api(path, options) : { version: 0, items: [{ id: 'dev_source', title: 'Existing proposal', summary: 'A linked outcome', status: 'proposed' }] }; };
  const ui = mountDevelopmentOrchestration({ root, request, api: apiRequest, pollMs: 0 });
  t.after(() => { ui.lock(); globalThis.document = original; });
  ui.setView('development'); await flush();
  const button = text => walk(root).find(node => node.tagName === 'button' && node.textContent === text);
  return { root, ui, calls, archiveCalls, get state() { return value; }, async click(text) { const node = button(text); assert.ok(node, 'missing button ' + text); assert.equal(node.disabled, false, text + ' disabled'); await node.onclick(); await flush(); }, button,
    field(label) { const node = walk(root).find(node => node.attributes['aria-label'] === label); assert.ok(node, 'missing field ' + label); return node; },
    async submit() { const dialog = walk(root).find(node => node.tagName === 'dialog' && node.open); const form = walk(dialog).find(node => node.tagName === 'form'); await form.onsubmit({ preventDefault() {} }); await flush(); },
  };
}

test('configurable P/E/R sequences permit the specified planning→execution patterns and either agent in every role', () => {
  assert.deepEqual(parseOrchestrationSequence('P1:claude → P2:codex → E1:codex -> E2:claude'), [{ type: 'P', agent: 'claude' }, { type: 'P', agent: 'codex' }, { type: 'E', agent: 'codex' }, { type: 'E', agent: 'claude' }]);
  assert.deepEqual(parseOrchestrationSequence('P:codex,E:claude,R:claude'), [{ type: 'P', agent: 'codex' }, { type: 'E', agent: 'claude' }, { type: 'R', agent: 'claude' }]);
  for (const invalid of ['', 'P:codex', 'E:unknown', 'E:claude; rm']) assert.throws(() => parseOrchestrationSequence(invalid));
});

test('configuration, approval, and actual Run are separate owner actions; pause/resume/cancel target the selected run', async t => {
  const f = await fixture(t);
  assert.equal(f.calls.filter(call => call.path !== '/state').length, 0);
  assert.equal(f.button('Run approved objective').disabled, true);
  await f.click('Edit sequence and limits');
  f.field('Stage sequence — P plan, E execute, R review').value = 'P:claude\nE:codex'; await f.submit();
  assert.equal(f.calls.filter(call => call.path === '/run').length, 0);
  assert.equal(f.calls.at(-2).body.action, 'configureObjective');
  await f.click('Approve objective');
  assert.equal(f.calls.filter(call => call.path === '/run').length, 0);
  await f.click('Run approved objective'); await f.click('Pause'); await f.click('Resume'); await f.click('Cancel');
  assert.deepEqual(f.calls.filter(call => call.path === '/control').map(call => [call.body.runId, call.body.action]), [['r1','pause'],['r1','resume'],['r1','cancel']]);
});

test('preference edits preserve the owner’s resource-efficiency key and never start model work', async t => {
  const f = await fixture(t); await f.click('Planning preferences');
  assert.equal(f.field('Speed (1–5)').value, '2'); assert.equal(f.field('Quality (1–5)').value, '5'); assert.equal(f.field('Resource efficiency (1–5)').value, '5');
  f.field('Speed (1–5)').value = '1'; await f.submit();
  const mutation = f.calls.find(call => call.path === '/command');
  assert.deepEqual(mutation.body.preferences, { speed: 1, quality: 5, resourceEfficiency: 5 });
  assert.equal(f.calls.some(call => call.path === '/run'), false);
});

test('run evidence separates reported work from engine checks and keeps absent provider usage unknown', async t => {
  const initial = state(); initial.runs = [{ id: 'r1', objectiveId: 'o1', status: 'completed', cycle: 1, recommendation: { reason: 'Acceptance criteria verified' }, consumption: { providerCalls: { codex: 1 }, measuredCostCents: null, measuredTokens: null }, acceptance: { status: 'passed', checks: [{ id: 'c1', description: 'Tests succeed', passed: true, output: 'Actual command output' }] }, stages: [{ type: 'E', agent: 'codex', status: 'completed', result: { workPerformed: '<script>literal work</script>', discoveries: ['Actual discovery'], tests: ['Agent reported test'], unresolvedIssues: [] } }] }];
  const f = await fixture(t, { initial });
  assert.match(f.root.textContent, /Engine verification · Passed/); assert.match(f.root.textContent, /Actual command output/); assert.match(f.root.textContent, /Agent-reported tests/); assert.match(f.root.textContent, /Unknown · no provider amount reported/);
  assert.match(f.root.textContent, /<script>literal work<\/script>/); assert.equal(walk(f.root).some(node => node.tagName === 'script'), false);
});

test('a failed submission retries with its original request ID and a locked screen rejects late private responses', async t => {
  let attempts = 0;
  const f = await fixture(t, { handle(path) { if (path === '/command' && ++attempts === 1) throw Error('Connection lost'); } });
  await f.click('Approve objective'); await f.click('Approve objective');
  const submissions = f.calls.filter(call => call.path === '/command'); assert.equal(submissions[0].body.requestId, submissions[1].body.requestId);
  const delayed = defer(); let hold = false;
  const g = await fixture(t, { handle(path) { if (path === '/state' && hold) return delayed.promise; } });
  hold = true; const loading = g.ui.load(); g.ui.lock(); delayed.resolve({ state: { ...state(), visions: [{ id: 'private', title: 'Private previous identity' }] } }); await loading;
  assert.equal(g.root.textContent.includes('Private previous identity'), false); assert.equal(g.root.textContent.includes('Synthetic objective'), false);
});

test('Development archive uses a versioned owner-authenticated snapshot contract', async t => {
  const f = await fixture(t, { api(path) { return path.startsWith('/api/development?action=get_orchestration_archive') ? { version: 7 } : {}; } });
  await f.click('Sync development archive');
  const write = f.archiveCalls.find(call => call.options?.method === 'POST');
  assert.equal(write.options.body.action, 'record_orchestration_snapshot'); assert.equal(write.options.body.args.sourceId, 'local-desktop'); assert.equal(write.options.body.args.expectedVersion, 7); assert.equal(write.options.body.args.snapshot.version, 3); assert.ok(write.options.body.args.requestId);
  assert.equal(f.calls.some(call => call.path === '/run'), false);
});

test('reconciliation is reviewable and does not mutate the repository before explicit confirmation', async t => {
  const initial = state(); initial.runs = [{ id: 'r1', objectiveId: 'o1', status: 'completed', workspace: '/isolated/run', sourceRepo: '/synthetic/repo', stages: [], acceptance: { status: 'passed', checks: [] } }];
  const f = await fixture(t, { initial }); await f.click('Reconcile');
  assert.equal(f.calls.some(call => call.path === '/control'), false);
  assert.match(f.root.textContent, /Apply this run’s changes only after reconciliation/); assert.ok(f.button('Reconcile changes'));
  await f.submit();
  assert.deepEqual(f.calls.filter(call => call.path === '/control').map(call => [call.body.runId, call.body.action]), [['r1', 'reconcile']]);
});

test('existing Development proposals import their source identity without approving or executing them', async t => {
  const f = await fixture(t); await f.click('Import Development proposal'); await f.submit();
  assert.equal(f.field('Objective title').value, 'Existing proposal'); assert.equal(f.field('Intended outcome').value, 'A linked outcome');
  f.field('Repository folder on laptop').value = '/synthetic/repo'; f.field('Check description').value = 'Owner inspects result'; await f.submit();
  const proposal = f.calls.find(call => call.body?.action === 'proposeObjective');
  assert.equal(proposal.body.sourceProposalId, 'dev_source'); assert.equal(proposal.body.projectId, 'p1');
  assert.equal(f.calls.some(call => call.path === '/run' || call.body?.action === 'approveObjective'), false);
});

test('manual acceptance requires explicit owner evidence and cannot override a failed executable check', async t => {
  const initial = state(); initial.objectives[0].acceptanceCriteria.push({ id: 'manual1', description: 'Inspect the resulting layout', kind: 'manual' });
  initial.runs = [{ id: 'r1', objectiveId: 'o1', status: 'paused', stages: [], acceptance: { status: 'manual-required', checks: [{ id: 'c1', kind: 'command', status: 'failed', verified: true }, { id: 'manual1', kind: 'manual', status: 'manual-required', verified: false }] } }];
  const f = await fixture(t, { initial });
  assert.equal(f.button('Verify: Tests succeed'), undefined);
  await f.click('Verify: Inspect the resulting layout'); assert.equal(f.calls.some(call => call.path === '/control'), false);
  f.field('What you inspected and observed').value = 'Inspected layout artifact outputs/layout.png at phone width.'; await f.submit();
  const write = f.calls.find(call => call.path === '/control');
  assert.equal(write.body.action, 'attestAcceptance'); assert.equal(write.body.criterionId, 'manual1'); assert.match(write.body.evidence, /outputs\/layout.png/);
  assert.equal(f.state.runs[0].acceptance.checks.find(check => check.id === 'c1').status, 'failed');
  assert.match(f.root.textContent, /Owner verification: Inspected layout artifact/);
});
