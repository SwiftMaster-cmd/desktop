import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { initResources, parseAntigravityUsage, parseGrokUsage } from '../local-host/resources.mjs';
import { DatabaseSync } from 'node:sqlite';

const agyPayload = { command: { data: { groups: [
  { name: 'Gemini Models', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-22T18:27:14Z' },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9999, disabled: true },
  ] },
  { name: 'Claude and GPT models', buckets: [
    { id: '3p-weekly', window: 'weekly', remaining_fraction: 1 },
    { id: '3p-5h', window: '5h', remaining_fraction: 1 },
  ] },
] } } };
// Codex speaks app-server JSON on stdin. Antigravity and Grok are one-shot CLIs that print and exit.
const fakeCodex = (primaryUsed, weeklyUsed) => (bin, args = []) => {
  const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.kill = () => {};
  p.stdin = new PassThrough();
  if (!args.includes('app-server')) {
    queueMicrotask(() => {
      if (String(bin).includes('grok')) { p.stderr.end("Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.\n"); p.stdout.end(); p.emit('close', 1); return; }
      p.stdout.end(JSON.stringify(agyPayload)); p.stderr.end(); p.emit('close', 0);
    });
    return p;
  }
  let buf = '';
  p.stdin.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.id === 1) p.stdout.write(JSON.stringify({ id: 1, result: {} }) + '\n');
    if (m.id === 2) p.stdout.write(JSON.stringify({ id: 2, result: { ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', planType: 'plus', primary: { usedPercent: primaryUsed, windowDurationMins: 300, resetsAt: 1796225008 }, secondary: { usedPercent: weeklyUsed, windowDurationMins: 10080, resetsAt: 1796793387 }, credits: { hasCredits: false, balance: '0' } } } }) + '\n'); } });
  return p;
};
async function fixture(t, { codex = [30, 20], clock = Date.parse('2026-12-02T11:00:00Z') } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'res-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let now = clock; const r = initResources({ DATA_DIR: dir }, { spawnProcess: fakeCodex(...codex), fetchImpl: async () => { throw new Error('no ollama'); }, now: () => now });
  t.after(() => r.close());
  return { dir, r, advance: (ms) => { now += ms; } };
}
const claudeLimit = (five, week, at = '2026-12-02T10:59:00Z') => ({ type: 'rate_limit_event', written_at: at, rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: five, resetsAt: 1796224800, status: 'allowed' }, seven_day: { utilization: week, resetsAt: 1796385600, status: 'allowed' } } } });
const claudeResult = { type: 'result', is_error: false, duration_ms: 1200, total_cost_usd: 0.0043, usage: { input_tokens: 2, cache_read_input_tokens: 9444, cache_creation_input_tokens: 21163, output_tokens: 4 }, modelUsage: { 'claude-haiku-5-5': {} } };

test('live allowance windows are read from both providers with source and freshness', async (t) => {
  const f = await fixture(t);
  await f.r.claudeRateLimit(claudeLimit(0.52, 0.46));
  const s = await f.r.status();
  assert.equal(s.quota.claude.primary.usedPercent, 52); assert.equal(s.quota.claude.secondary.windowMins, 10080); assert.equal(s.quota.claude.freshness, 'fresh');
  assert.equal(s.quota.codex.primary.usedPercent, 30); assert.equal(s.quota.codex.plan, 'plus'); assert.equal(s.quota.codex.credits.unit, 'unverified');
  assert.equal(s.system.localLlm.status, 'unavailable');
  f.advance(20 * 60e3); assert.equal((await f.r.status()).quota.claude.freshness, 'stale');
});

test('usage rows are per run, replay-safe, and Claude cost is labelled notional; quota is never charged to a task', async (t) => {
  const f = await fixture(t);
  await f.r.claudeUsage(claudeResult, { runId: 'run-1', surface: 'claude-chat' });
  await f.r.claudeUsage(claudeResult, { runId: 'run-1', surface: 'claude-chat' });
  await f.r.codexUsage({ input_tokens: 100, cached_input_tokens: 80, output_tokens: 10, reasoning_output_tokens: 5 }, { runId: 'run-2', surface: 'codex-chat' });
  await f.r.codexUsage(null, { runId: 'run-3', surface: 'development', outcome: 'failed' });
  await f.r.claudeRateLimit(claudeLimit(0.6, 0.5));
  const rows = (await readFile(join(f.dir, 'resources', 'ledger.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const usage = rows.filter((r) => r.kind === 'usage');
  assert.equal(usage.length, 3);
  const c = usage.find((r) => r.id === 'run-1');
  assert.equal(c.costKind, 'notional-subscription'); assert.equal(c.tokens.cachedInput, 9444); assert.equal(c.model, 'claude-haiku-5-5');
  assert.equal(usage.find((r) => r.id === 'run-3').evidenceKind, 'unavailable');
  assert.ok(rows.filter((r) => r.kind === 'quota').every((r) => r.attribution === 'shared' && !r.taskId));
  const h = await f.r.history();
  assert.equal(h.runs, 3); assert.equal(h.failedRuns, 1); assert.equal(h.byProvider.codex.unmeasured, 1);
});

test('allocation keeps the interactive reserve, honours weekly limits, waits on stale evidence, and never picks paid API', async (t) => {
  const f = await fixture(t, { codex: [85, 20] });
  await f.r.claudeRateLimit(claudeLimit(0.4, 0.3));
  let d = await f.r.decide({ kind: 'development' });
  assert.equal(d.choice, 'claude'); assert.equal(d.paidApi, 'off');
  assert.match(d.options.find((o) => o.provider === 'codex').reasons.join(), /kept for you/);
  assert.equal((await f.r.decide({ kind: 'interactive' })).options.every((o) => o.allowed), true, 'interactive is not blocked by reserves');
  await f.r.claudeRateLimit(claudeLimit(0.4, 0.65, '2026-12-02T10:59:30Z'));
  assert.match((await f.r.decide({ kind: 'overnight', providers: ['claude'] })).options[0].reasons.join(), /weekly window 65% used/);
  f.advance(3 * 3600e3);
  assert.match((await f.r.decide({ kind: 'development', providers: ['claude'] })).options[0].reasons.join(), /no fresh claude allowance/);
});

test('leases are atomic per policy cap, release cleanly, and crashed owners do not block forever', async (t) => {
  const f = await fixture(t);
  const a = await f.r.acquire({ provider: 'codex', kind: 'development' });
  assert.ok(a); assert.equal(await f.r.acquire({ provider: 'codex', kind: 'development' }), null);
  assert.ok(await f.r.acquire({ provider: 'claude', kind: 'development' }), 'other provider has its own slot');
  a.release(); assert.ok(await f.r.acquire({ provider: 'codex', kind: 'development' }));
  // A lease held by a process that no longer exists is released on the next acquire.
  const db = new DatabaseSync(join(f.dir, 'resources', 'leases.sqlite'));
  db.exec("UPDATE leases SET released_at=1 WHERE provider='claude'");
  db.prepare("INSERT INTO leases (id, provider, kind, owner_pid, created_at, expires_at) VALUES ('dead','claude','development',2147483646,0,99999999999999)").run(); db.close();
  assert.ok(await f.r.acquire({ provider: 'claude', kind: 'development' }), 'dead owner lease reclaimed');
  await f.r.setPolicy({ allowPaidApi: true });
  assert.equal((await f.r.decide({ kind: 'interactive' })).paidApi, 'off', 'paid API needs a ceiling too');
});

test('saver: light turns go to Sonnet with low effort, heavy ones keep the default, chats cap context, sessions keep their model, pressure lightens everything', async (t) => {
  const f = await fixture(t);
  await f.r.claudeRateLimit(claudeLimit(0.2, 0.3));
  let p = await f.r.costPlan({ prompt: 'thanks' });
  assert.equal(p.model, 'sonnet'); assert.equal(p.effort, 'low'); assert.equal(p.autocompact, 160000);
  p = await f.r.costPlan({ prompt: 'Build the notification scheduler and fix the failing tests' });
  assert.equal(p.model, null, 'heavy work keeps the strongest default'); assert.equal(p.effort, null);
  f.r.rememberSession('s1', null);
  assert.equal((await f.r.costPlan({ prompt: 'ok', sessionId: 's1' })).model, null, 'a session keeps its model to protect its cache');
  await f.r.claudeRateLimit(claudeLimit(0.75, 0.3, '2026-12-02T10:59:40Z'));
  assert.equal((await f.r.costPlan({ prompt: 'Build the thing' })).model, 'sonnet', 'new chats lighten under pressure');
  assert.equal((await f.r.costPlan({ prompt: 'Build more', sessionId: 's1' })).model, null, 'ongoing session unchanged below hard limit');
  await f.r.claudeRateLimit(claudeLimit(0.9, 0.3, '2026-12-02T10:59:50Z'));
  assert.equal((await f.r.costPlan({ prompt: 'Build more', sessionId: 's1' })).model, 'sonnet', 'hard pressure switches ongoing chats');
  assert.equal((await f.r.costPlan({ surface: 'together' })).model, 'haiku');
  assert.equal((await f.r.costPlan({ surface: 'together-grok' })).model, 'grok-4.6');
  assert.equal((await f.r.costPlan({ surface: 'together-grok' })).effort, 'low');
  assert.equal((await f.r.costPlan({ surface: 'together-antigravity' })).model, 'gemini-helium-low');
  assert.equal((await f.r.savings()).mode, 'strict');
  await f.r.setPolicy({ saver: 'off' });
  assert.deepEqual(await f.r.costPlan({ prompt: 'thanks' }), { model: null, effort: null, autocompact: null, reason: 'saver off' });
  assert.equal((await f.r.costPlan({ surface: 'together' })).model, 'haiku', 'Together keeps its cheaper model when the saver is off');
});

test('Together reserve, weekly pacing and background hours gate background work with a readyAt; chats lighten instead of eating the Together reserve', async (t) => {
  const f = await fixture(t, { codex: [10, 10] });
  await f.r.claudeRateLimit(claudeLimit(0.72, 0.3));
  let d = await f.r.decide({ kind: 'development', providers: ['claude'] });
  assert.match(d.options[0].reasons.join(), /kept for you \(20%\) and Together \(10%\)/);
  assert.ok(d.readyAt, 'blocked work says when it should clear');
  assert.equal((await f.r.decide({ kind: 'together', providers: ['claude'] })).choice, 'claude', 'Together may use the reserve');
  await f.r.setPolicy({ developmentWeeklyMaxPercent: 95 });
  await f.r.claudeRateLimit(claudeLimit(0.2, 0.9, '2026-12-02T10:59:30Z'));
  d = await f.r.decide({ kind: 'development', providers: ['claude'] });
  assert.match(d.options[0].reasons.join(), /ahead of the weekly pace \(90% used, 81% budgeted/);
  await f.r.setPolicy({ pacing: false, backgroundHours: { from: (new Date(Date.parse('2026-12-02T11:00:00Z')).getHours() + 2) % 24, to: (new Date(Date.parse('2026-12-02T11:00:00Z')).getHours() + 4) % 24 } });
  d = await f.r.decide({ kind: 'development', providers: ['claude'] });
  assert.match(d.options[0].reasons.join(), /outside background hours/); assert.doesNotMatch(d.options[0].reasons.join(), /pace/);
  await f.r.claudeRateLimit(claudeLimit(0.93, 0.3, '2026-12-02T10:59:40Z'));
  const plan = await f.r.costPlan({ surface: 'claude-chat', prompt: 'please implement the queue and fix the tests' });
  assert.equal(plan.effort, 'low'); assert.match(plan.reason, /for Together/);
});

test('Codex effort per message and per stage, fixed model settings, and the per-conversation/per-message breakdown', async (t) => {
  const f = await fixture(t, { codex: [10, 10] });
  await f.r.readCodexQuota({ force: true });
  assert.equal((await f.r.costPlan({ surface: 'codex-chat', prompt: 'thanks' })).effort, 'low');
  assert.equal((await f.r.costPlan({ surface: 'codex-chat', prompt: 'what is in the notes folder about the trips we took last summer to the lake?' })).effort, 'medium');
  assert.equal((await f.r.costPlan({ surface: 'codex-chat', prompt: 'implement the resource queue and add tests for it' })).effort, null);
  assert.equal((await f.r.costPlan({ surface: 'stage', stage: 'P', agent: 'codex' })).effort, 'high');
  assert.equal((await f.r.costPlan({ surface: 'stage', stage: 'R', agent: 'claude' })).model, 'sonnet');
  assert.equal((await f.r.costPlan({ surface: 'together-codex' })).effort, 'low');
  await f.r.setPolicy({ chatModel: 'haiku', codexEffort: 'high' });
  assert.equal((await f.r.costPlan({ surface: 'claude-chat', prompt: 'implement everything' })).model, 'haiku');
  assert.equal((await f.r.costPlan({ surface: 'codex-chat', prompt: 'ok' })).effort, 'high');
  await f.r.claudeUsage(claudeResult, { runId: 'm1', surface: 'claude-chat', sessionId: 's1', label: 'Fix the dock' });
  await f.r.claudeUsage({ ...claudeResult, total_cost_usd: 0.5 }, { runId: 'm2', surface: 'claude-chat', sessionId: 's1', label: 'and the menu' });
  await f.r.codexUsage({ input_tokens: 100000, cached_input_tokens: 80000, output_tokens: 2000 }, { runId: 'm3', surface: 'codex-chat', sessionId: 'c1', label: 'Look at notes' });
  const u = await f.r.usage();
  assert.equal(u.totals.runs, 3);
  const s1 = u.conversations.find((c) => c.key === 's1');
  assert.equal(s1.runs, 2); assert.equal(s1.label, 'Fix the dock'); assert.equal(s1.cents, 50); assert.deepEqual(s1.spark, [0.43, 49.57]);
  assert.equal(u.recent.find((r) => r.runId === 'm2')?.cents ?? 49.57, 49.57);
  f.r.liveStart('live-1', { surface: 'claude-chat', label: 'Thinking' }); f.r.liveTick('live-1', { calls: 1, context: 900, read: 800 }); f.r.liveTick('live-1', { calls: 1, context: 1200, read: 1100 });
  const lv = (await f.r.usage()).live.find((x) => x.id === 'live-1');
  assert.equal(lv.calls, 2); assert.equal(lv.context, 1200); assert.equal(lv.read, 1900);
  await f.r.claudeUsage({ ...claudeResult, total_cost_usd: 0.6 }, { runId: 'live-1', surface: 'claude-chat', sessionId: 's1' });
  assert.equal((await f.r.usage()).live.some((x) => x.id === 'live-1'), false);
  const c1 = u.recent.find((r) => r.sessionId === 'c1');
  assert.equal(c1.estimated, true); assert.equal(c1.cents, 5.5); assert.equal(c1.label, 'Look at notes');
  assert.equal(u.byHour.length, 24); assert.ok(u.byHour.at(-1).cents > 50);
});

test('resource queue resumes the oldest allowance-paused run once its provider has room, one per tick', async (t) => {
  const f = await fixture(t, { codex: [10, 10] });
  await f.r.readCodexQuota({ force: true });
  const { startResourceQueue } = await import('../local-host/resource-queue.mjs');
  const state = { version: 3, objectives: [{ id: 'o1', title: 'Ship it' }], runs: [
    { id: 'run-bbbbbbbb', objectiveId: 'o1', status: 'paused', reason: 'Waiting', resourceWait: { kind: 'development', agent: 'codex', since: '2026-12-02T10:30:00Z' } },
    { id: 'run-aaaaaaaa', objectiveId: 'o1', status: 'paused', reason: 'Waiting', resourceWait: { kind: 'development', agent: 'codex', since: '2026-12-02T10:00:00Z' } },
    { id: 'run-cccccccc', objectiveId: 'o1', status: 'paused', reason: 'Paused by owner.' } ] };
  const calls = [];
  const q = startResourceQueue({ engine: { snapshot: () => ({ state }), control: async (c) => { calls.push(c); } }, intervalMs: 1e9 });
  t.after(() => q.stop());
  assert.deepEqual(q.waiting().map((x) => x.id), ['run-aaaaaaaa', 'run-bbbbbbbb']);
  assert.equal((await f.r.status()).queue.length, 2);
  await q.tick();
  assert.equal(calls.length, 1); assert.equal(calls[0].runId, 'run-aaaaaaaa'); assert.equal(calls[0].action, 'resume'); assert.match(calls[0].requestId, /^resq-/);
});

test('rows keep what each message did, and the digest + ask let a small model explain it', async (t) => {
  const f = await fixture(t, { codex: [10, 10] });
  f.r.liveStart('d1', { surface: 'claude-chat', label: 'Wire the dock' });
  f.r.liveTick('d1', { calls: 1, context: 1000, read: 1000 }); f.r.liveTick('d1', { steps: 2, tools: ['Read', 'Edit'] }); f.r.liveTick('d1', { errors: 1 }); f.r.liveTick('d1', { calls: 1, context: 5000, read: 5000 });
  await f.r.claudeUsage(claudeResult, { runId: 'd1', surface: 'claude-chat', sessionId: 'sd', label: 'Wire the dock' });
  await f.r.claudeUsage({ ...claudeResult, total_cost_usd: 0.9 }, { runId: 'd2', surface: 'claude-chat', sessionId: 'sd', label: 'and again' });
  const raw = (await readFile(join(f.dir, 'resources', 'ledger.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const row = raw.find((r) => r.id === 'd1');
  assert.equal(row.work, 'edit'); assert.deepEqual(row.activity.tools, { Read: 1, Edit: 1 }); assert.equal(row.activity.toolErrors, 1); assert.equal(row.activity.peakContext, 5000);
  assert.ok(row.cacheHitPct > 20 && row.cacheHitPct < 40); assert.ok(Math.abs(Object.values(row.costSplit).reduce((a, b) => a + b, 0) - row.costCents) < 0.05);
  const d = await f.r.digest({ days: 1 });
  assert.equal(d.totals.messages, 2); assert.equal(d.workloads[0].id, 'sd'); assert.equal(d.workloads[0].messages, 2);
  assert.ok(d.byWork.some((w) => w.work === 'edit')); assert.match(d.text, /Wire the dock/); assert.match(d.text, /not billed/);
  const rows = await f.r.rowsFor({ session: 'sd' }); assert.equal(rows.count, 2); assert.equal(rows.rows[1].tools.Edit, 1);
  await assert.rejects(() => f.r.ask({ question: 'why?' }), /No model/);
  let seen; f.r.setAsker(async ({ question, context }) => { seen = { question, context }; return 'Because of the dock chat.'; });
  const a = await f.r.ask({ question: 'why?', session: 'sd' });
  assert.equal(a.answer, 'Because of the dock chat.'); assert.match(seen.context, /Messages of the selected workload/);
});

test('Antigravity remaining fraction becomes used percent, and a disabled window is not a percent', () => {
  const groups = parseAntigravityUsage(agyPayload);
  assert.equal(groups[0].name, 'Antigravity · Gemini');
  assert.equal(groups[0].secondary.usedPercent, 100);
  assert.equal(groups[0].secondary.resetsAt, '2026-12-22T18:27:14Z');
  assert.equal(groups[0].primary.disabled, true);
  assert.equal(groups[0].primary.usedPercent, undefined);
  assert.equal(groups[1].name, 'Antigravity · Claude/GPT');
  assert.equal(groups[1].primary.usedPercent, 0);
  assert.equal(groups[1].secondary.usedPercent, 0);
  assert.equal(parseGrokUsage({ session: { inputTokens: 10 } }), null);
  assert.equal(parseGrokUsage({ primary: { usedPercent: 12, windowMins: 300 }, secondary: { used_percent: 40 } }).secondary.usedPercent, 40);
});

test('status shows Antigravity groups and a Grok note without putting them on the allocator', async (t) => {
  const f = await fixture(t);
  await f.r.claudeRateLimit(claudeLimit(0.4, 0.3));
  const s = await f.r.status();
  assert.equal(s.quota.antigravity.groups[0].secondary.usedPercent, 100);
  assert.equal(s.quota.antigravity.groups[0].primary.disabled, true);
  assert.equal(s.quota.antigravity.groups[1].primary.usedPercent, 0);
  assert.equal(s.quota.grok.note, "needs Grok's background service");
  assert.equal(s.quota.grok.primary, undefined);
  const d = await f.r.decide({ kind: 'development' });
  assert.deepEqual(d.options.map((o) => o.provider).sort(), ['claude', 'codex']);
});
