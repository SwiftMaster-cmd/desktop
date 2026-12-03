import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DevelopmentStageProviders } from '../local-host/development-stage-providers.mjs';
import {initResources} from '../local-host/resources.mjs';

const result = () => ({ workPerformed: 'Implemented a candidate ✓', discoveries: [], decisions: [], changes: [], tests: [{ passed: true, source: 'model-report' }], unresolvedIssues: [], resources: { measured: { inputTokens: 99999, costCents: 99999 }, estimated: { estimatedTokens: 42, basis: 'Planning estimate' } }, recommendedNextAction: 'review' });
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function childProcess(script) {
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.signals = []; child.prompt = ''; child.closed = false;
  child.stdin.setEncoding('utf8'); child.stdin.on('data', text => { child.prompt += text; });
  child.event = event => child.stdout.write(JSON.stringify(event) + '\n');
  child.close = code => { if (child.closed) return; child.closed = true; child.stdout.end(); child.stderr.end(); queueMicrotask(() => child.emit('close', code)); };
  child.kill = signal => { child.signals.push(signal); child.close(null); return true; };
  child.stdin.on('finish', () => queueMicrotask(() => script?.(child)));
  return child;
}
async function fixture(t, script) {
  const dir = await mkdtemp(join(tmpdir(), 'development-stage-adapter-')), calls = [], children = [];
  t.after(() => rm(dir, { recursive: true, force: true }));
  const provider = new DevelopmentStageProviders({ CODEX_BIN: '/test/codex', CLAUDE_BIN: '/test/claude' }, { spawnProcess(binary, args, options) { const child = childProcess(script); calls.push({ binary, args, options, child }); children.push(child); return child; } });
  let sequence = 0;
  const options = (agent = 'codex', type = 'P', extra = {}) => ({ context: { objective: { id: 'objective_test', title: 'Bounded work' }, stage: { id: 'stage_' + ++sequence, agent, type }, previousDiscoveries: [] }, workspace: dir, artifactsDir: join(dir, 'artifacts'), timeoutMs: 1000, signal: new AbortController().signal, ...extra });
  return { dir, provider, calls, children, options };
}
function complete(child, agent, value = result(), usage = true) {
  if (agent === 'codex') {
    child.event({ type: 'item.started', item: { type: 'command_execution' } });
    child.event({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(value) } });
    child.event({ type: 'turn.completed', ...(usage ? { usage: { input_tokens: 7, output_tokens: 2 } } : {}) });
  } else child.event({ type: 'result', result: JSON.stringify(value), is_error: false, ...(usage ? { usage: { input_tokens: 9, output_tokens: 3 }, total_cost_usd: 0.03 } : {}) });
  child.close(0);
}

test('either native provider can plan, execute or review with the correct selected permission mode', async t => {
  const f = await fixture(t, child => complete(child, child.agent));
  // Choose the synthetic provider from its executable; no model network or child Node process is used.
  f.provider.spawnProcess = (binary, args, options) => { const child = childProcess(c => complete(c, binary.endsWith('codex') ? 'codex' : 'claude')); f.calls.push({ binary,args,options,child }); return child; };
  for (const agent of ['codex','claude']) for (const type of ['P','E','R']) {
    const reply = await f.provider.run(f.options(agent, type)), call = f.calls.at(-1);
    assert.equal(reply.result.workPerformed, result().workPerformed); assert.equal(call.options.cwd, f.dir); assert.equal(call.options.detached, true);
    assert.ok(!call.args.includes('--resume'), 'every stage is an independent fresh session');
    if (agent === 'codex') assert.ok(call.args.includes(`sandbox_mode="${type === 'E' ? 'workspace-write' : 'read-only'}"`));
    else assert.equal(call.args[call.args.indexOf('--permission-mode') + 1], type === 'E' ? 'acceptEdits' : 'plan');
    assert.match(call.child.prompt, type === 'P' ? /PLANNING/ : type === 'R' ? /INDEPENDENT REVIEW/ : /EXECUTION/);
    assert.equal(reply.result.resources.measured.inputTokens, agent === 'codex' ? 7 : 9, 'native usage replaces model-invented usage');
    assert.equal(reply.result.resources.measured.costCents, agent === 'codex' ? null : 3);
    assert.equal(reply.result.resources.estimated.estimatedTokens, 42); assert.equal(typeof reply.measured.elapsedMs, 'number');
    assert.equal(JSON.parse(await readFile(reply.artifact, 'utf8')).resources.measured.inputTokens, agent === 'codex' ? 7 : 9);
  }
});

test('task capability stays in process environment and never enters prompts or saved result evidence', async t => {
  const secret = 'private-task-capability-sentinel', f = await fixture(t, child => complete(child, 'codex'));
  const response = await f.provider.run(f.options('codex','E',{ processEnv: { DESKTOP_TASK_TOKEN: secret, DESKTOP_TASK_ID: 'task_one' } }));
  assert.equal(f.calls[0].options.env.DESKTOP_TASK_TOKEN, secret);
  assert.ok(!f.children[0].prompt.includes(secret)); assert.ok(!JSON.stringify(f.calls[0].args).includes(secret)); assert.ok(!JSON.stringify(response).includes(secret));
  assert.ok(!(await readFile(response.artifact, 'utf8')).includes(secret));
});

test('provider omissions and invalid usage stay unknown instead of becoming fabricated zero costs or tokens', async t => {
  const f = await fixture(t, child => complete(child, 'claude', result(), false));
  const response = await f.provider.run(f.options('claude','R'));
  for (const field of ['inputTokens','outputTokens','costCents']) assert.equal(response.measured[field], null);
  assert.equal(response.measured.source, 'native-provider');
  const g = await fixture(t, child => { child.event({type:'result',is_error:false,result:JSON.stringify(result()),usage:{input_tokens:-1,output_tokens:'2'},total_cost_usd:-10});child.close(0); });
  const invalid = await g.provider.run(g.options('claude','E')); assert.equal(invalid.measured.inputTokens,null); assert.equal(invalid.measured.outputTokens,null); assert.equal(invalid.measured.costCents,null);
});

test('native completion and a valid structured result are both required', async t => {
  for (const scenario of ['bad-json','missing-fields','no-completion','native-error']) {
    const f = await fixture(t, child => {
      if (scenario === 'native-error') child.event({ type:'turn.failed', error:{message:'Unavailable provider allowance.'} });
      else {
        child.event({type:'item.completed',item:{type:'agent_message',text:scenario==='bad-json'?'not JSON':scenario==='missing-fields'?'{}':JSON.stringify(result())}});
        if (scenario !== 'no-completion') child.event({type:'turn.completed'});
      }
      child.close(0);
    });
    await assert.rejects(f.provider.run(f.options()), error => /structured|complete|allowance/i.test(error.message) && typeof error.measured.elapsedMs === 'number');
  }
});

test('cancelling one stage terminates only its own process while another provider continues', async t => {
  const f = await fixture(t), firstController = new AbortController(), secondController = new AbortController();
  const first = f.provider.run(f.options('codex','E',{signal:firstController.signal})); first.catch(()=>{});
  const second = f.provider.run(f.options('claude','P',{signal:secondController.signal}));
  for(let i=0;i<100&&f.children.length<2;i++)await pause(1);
  firstController.abort();
  await assert.rejects(first, error => error.name === 'AbortError');
  // Codex prepares a per-stage profile before spawning, so launch order is not fixed: find each by binary.
  const codexChild = f.calls.find(c => c.binary === '/test/codex').child, claudeChild = f.calls.find(c => c.binary === '/test/claude').child;
  assert.deepEqual(codexChild.signals,['SIGTERM']); assert.deepEqual(claudeChild.signals,[]);
  complete(claudeChild,'claude'); assert.equal((await second).result.workPerformed,result().workPerformed);
});

test('timeouts stop the selected stage and pre-cancelled stages never spawn', async t => {
  const f = await fixture(t), keepAlive = setTimeout(()=>{},500);
  try { await assert.rejects(f.provider.run(f.options('codex','E',{timeoutMs:10})),error=>/allocation expired/.test(error.message)); }
  finally { clearTimeout(keepAlive); }
  assert.deepEqual(f.children[0].signals,['SIGTERM']);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.provider.run(f.options('claude','R',{signal:controller.signal})),error=>error.name==='AbortError'); assert.equal(f.children.length,1);
});

test('native stage output is schema-constrained and Claude structured_output is the actual receipt',async t=>{
 const f=await fixture(t,child=>{const value=result();value.resources={measured:null,estimated:null};child.event({type:'result',is_error:false,result:'A human-readable summary.',structured_output:value,usage:{input_tokens:3,output_tokens:2}});child.close(0);});
 const reply=await f.provider.run(f.options('claude','E'));assert.equal(reply.result.workPerformed,'Implemented a candidate ✓');
 const args=f.calls[0].args;assert.ok(args.includes('--json-schema'));const schema=JSON.parse(args[args.indexOf('--json-schema')+1]);assert.equal(schema.additionalProperties,false);assert.ok(schema.required.includes('unresolvedIssues'));
 const codex=await fixture(t,child=>complete(child,'codex'));await codex.provider.run(codex.options('codex','E'));
 const argv=codex.calls[0].args;assert.ok(argv.includes('--output-schema'));const saved=JSON.parse(await readFile(argv[argv.indexOf('--output-schema')+1],'utf8'));assert.deepEqual(saved,schema);
});

test('a final record without a newline reaches both stage evidence and the usage ledger',async t=>{
 const f=await fixture(t,child=>{child.stdout.write(JSON.stringify({type:'result',is_error:false,structured_output:result(),usage:{input_tokens:3,output_tokens:2},total_cost_usd:0.001}));child.close(0);});
 const clock=Date.parse('2026-12-03T04:00:00Z');const tracker=initResources({DATA_DIR:f.dir},{now:()=>clock,fetchImpl:async()=>{throw Error('No model server');},spawnProcess:()=>{throw Error('No quota probe');}});
 t.after(()=>tracker.close());await tracker.setPolicy({pacing:false,backgroundHours:{from:0,to:0},localCpuLoadMax:1000,localMinFreeMemPercent:0});
 await tracker.claudeRateLimit({type:'rate_limit_event',written_at:new Date(clock).toISOString(),rate_limit_info:{status:'allowed',unifiedWindows:{five_hour:{utilization:0.1,resetsAt:(clock+3600000)/1000}}}});
 const reply=await f.provider.run(f.options('claude','E'));assert.equal(reply.measured.inputTokens,3);
 await tracker.record({id:'ledger-barrier',kind:'fixture'});
 const rows=(await readFile(join(f.dir,'resources','ledger.jsonl'),'utf8')).trim().split('\n').map(JSON.parse),usage=rows.find(row=>row.kind==='usage');
 assert.equal(usage.tokens.input,3);assert.equal(usage.tokens.output,2);assert.equal(usage.evidenceKind,'measured');assert.equal(usage.outcome,'completed');
});
