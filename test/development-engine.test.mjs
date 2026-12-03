import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DevelopmentEngine } from '../local-host/development-engine.mjs';

const execute = promisify(execFile);
const git = async (repo, ...args) => (await execute('git', ['-C', repo, ...args], { encoding: 'utf8' })).stdout.trim();
const sleep = duration => new Promise(resolve => setTimeout(resolve, duration));
const configuration = extra => ({
  sequence: [{ type: 'P', agent: 'claude' }, { type: 'E', agent: 'codex' }, { type: 'R', agent: 'claude' }],
  maxCycles: 2, maxStages: 6, maxDurationMs: 60_000, stageTimeoutMs: 10_000,
  maxParallelObjectives: 2, providerCallLimits: { codex: 3, claude: 5 }, maxReportedCostCents: null, ...extra,
});
const stageResult = changes => ({ workPerformed: 'Inspect and implement the bounded fixture.', discoveries: ['The fixture is a real Git repository.'], decisions: ['Preserve its source until reconciliation.'], changes, tests: [], unresolvedIssues: [], resources: { measured: null, estimated: null }, recommendedNextAction: 'continue' });

async function fixture(t, { provider, config, verificationRunner } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-orchestration-engine-')), repo = join(root, 'source');
  await execute('git', ['init', '-b', 'main', repo]); await writeFile(join(repo, 'README.md'), 'Base source\n');
  await git(repo, 'add', 'README.md'); await git(repo, '-c','user.name=Test','-c','user.email=test@localhost','commit','-m','Base fixture');
  const calls = [];
  const providers = { async run(options) {
    calls.push(options.context);
    if (provider) return provider(options);
    const changes = options.context.stage.type === 'E' ? ['feature.txt'] : [];
    if (changes.length) await writeFile(join(options.workspace, 'feature.txt'), 'Implemented in isolation\n');
    return { result: stageResult(changes), measured: { elapsedMs: 1, inputTokens: null, outputTokens: null, costCents: null } };
  } };
  // This adapter exercises Git/acceptance state in disposable fixtures. Native sandbox
  // confinement and fail-closed behavior are covered by development-verification.test.mjs.
  const fixtureVerification = ({command,workspace,timeoutMs,signal}) => execute(command[0], command.slice(1), {cwd:workspace,encoding:'utf8',timeout:timeoutMs,signal,maxBuffer:64000,env:{PATH:'/usr/bin:/bin'}});
  const engine = new DevelopmentEngine({ DATA_DIR: join(root, 'private') }, { providers, verificationRunner:verificationRunner??fixtureVerification });
  t.after(async () => {
    await engine.close();
    for (let i = 0; i < 200 && engine.active.size; i++) await sleep(10);
    engine.db.close(); engine.coordination.close(); await rm(root, { recursive: true, force: true });
  });
  let counter = 0;
  const command = async (action, payload) => (await engine.command({ action, ...payload, expectedVersion: engine.read().version, requestId: 'engine_command_' + ++counter })).result;
  const vision = await command('createVision', { title: 'Functional orchestration' });
  const project = await command('createProject', { visionId: vision.id, title: 'Verified isolation' });
  async function objective(title = 'Implement a file', extra = {}, approve = true) {
    const record = await command('proposeObjective', { projectId: project.id, title, description: 'Add a file without altering the source checkout.', repoPath: repo, acceptanceCriteria: [{id:'file-test',kind:'command',description:'A real test executable finds feature.txt',command:['/usr/bin/test','-f','feature.txt']}], ...extra });
    await command('configureObjective', { id: record.id, config: configuration(config) });
    if (approve) await command('approveObjective', { id: record.id });
    return engine.read().objectives.find(item => item.id === record.id);
  }
  const start = record => engine.start({ objectiveId: record.id, expectedVersion: engine.read().version, requestId: 'engine_start_' + ++counter });
  const control = (run, action) => engine.control({ runId: run.id, action, expectedVersion: engine.read().version, requestId: 'engine_control_' + ++counter });
  async function settled(run) {
    for (let i = 0; i < 600; i++) { const current = engine.read().runs.find(item => item.id === run.id); if (!engine.active.has(run.id) && !['queued','running'].includes(current.status)) return current; await sleep(10); }
    throw new Error('Run did not settle: ' + JSON.stringify(engine.read().runs.find(item => item.id === run.id)));
  }
  return { root, repo, engine, calls, command, objective, start, control, settled };
}

test('real Git worktrees and command checks execute P/E/R while source stays unchanged until explicit reconciliation', async t => {
  const f = await fixture(t), objective = await f.objective(), sourceHead = await git(f.repo,'rev-parse','HEAD');
  const run = await f.settled(await f.start(objective));
  assert.equal(run.status,'completed'); assert.equal(run.acceptance.status,'passed'); assert.equal(run.acceptance.verified,true);
  assert.deepEqual(run.stages.map(stage => stage.type),['P','E','R']);
  assert.notEqual(run.workspace,f.repo); assert.equal(await git(f.repo,'rev-parse','HEAD'),sourceHead);
  assert.equal(await stat(join(f.repo,'feature.txt')).then(()=>true).catch(()=>false),false);
  assert.equal(await readFile(join(run.workspace,'feature.txt'),'utf8'),'Implemented in isolation\n');
  assert.equal(run.acceptance.checks[0].exitCode,0); assert.equal(run.consumption.unknownCostStages,3);
  assert.equal(run.consumption.knownReportedCostCents,0); assert.equal(run.cycles.length,1,'unused cycles are not mandatory work');
  assert.equal(f.calls[1].previousDiscoveries[0].type,'P'); assert.equal(f.calls[2].previousDiscoveries[1].type,'E');
  assert.ok(!JSON.stringify(f.calls).includes('DESKTOP_TASK_TOKEN'),'process capabilities never enter model context');
  await f.control(run,'reconcile');
  assert.equal(await readFile(join(f.repo,'feature.txt'),'utf8'),'Implemented in isolation\n');
  assert.equal(f.engine.read().objectives.find(item=>item.id===objective.id).implementationStatus,'integrated');
});

test('discussion/proposal never starts a process; stale or unapproved execution is refused', async t => {
  const f = await fixture(t), objective = await f.objective('Unapproved',{},false);
  assert.equal(f.calls.length,0);
  await assert.rejects(f.start(objective),error=>error.status===403);
  await f.command('approveObjective',{id:objective.id});
  await assert.rejects(f.engine.start({objectiveId:objective.id,expectedVersion:f.engine.read().version-1,requestId:'stale_start_request'}),error=>error.status===409);
  assert.equal(f.engine.read().runs.length,0);
});

test('resource denial records a waiting gate without inventing an executed or unmeasured model stage',async t=>{
 const f=await fixture(t,{provider:async()=>{throw Object.assign(new Error('Waiting for quota evidence.'),{name:'ResourceWait',kind:'development',readyAt:null,measured:{elapsedMs:0,source:'allocator'}});}});
 const objective=await f.objective(),run=await f.settled(await f.start(objective));
 assert.equal(run.status,'paused');assert.equal(run.resourceWait.agent,'claude');assert.equal(run.stages.length,0);
 assert.equal(run.consumption.unknownTokenStages,0);assert.equal(run.consumption.unknownCostStages,0);assert.deepEqual(run.consumption.providerCalls,{codex:0,claude:0});
});

test('cancellation during a pending resource gate cannot revive the run as queued work',async t=>{
 let entered,release;const ready=new Promise(resolve=>{entered=resolve;}),wait=new Promise(resolve=>{release=resolve;});
 const f=await fixture(t,{provider:async()=>{entered();await wait;throw Object.assign(new Error('Waiting for quota.'),{name:'ResourceWait'});}});
 const objective=await f.objective(),started=await f.start(objective);await ready;await f.control(started,'cancel');release();
 const run=await f.settled(started);assert.equal(run.status,'cancelled');assert.equal(run.resourceWait,null);assert.equal(run.stages.length,0);assert.equal(run.consumption.unknownTokenStages,0);
});

test('manual Git reconciliation remains visible to host idle checks until it finishes',async t=>{
 let entered,release;const ready=new Promise(resolve=>{entered=resolve;}),wait=new Promise(resolve=>{release=resolve;});
 const f=await fixture(t,{verificationRunner:async({command,workspace,timeoutMs,signal})=>{if(workspace.includes('orchestration-reconciliation')){entered();await wait;}return execute(command[0],command.slice(1),{cwd:workspace,encoding:'utf8',timeout:timeoutMs,signal,env:{PATH:'/usr/bin:/bin'}});}});
 const objective=await f.objective(),run=await f.settled(await f.start(objective));const integrating=f.control(run,'reconcile');await ready;
 assert.ok(f.engine.snapshot().runtime.activeRunIds.includes(run.id));assert.deepEqual(f.engine.snapshot().runtime.activeGitRunIds,[run.id]);release();await integrating;
 assert.equal(f.engine.snapshot().runtime.activeGitRunIds.length,0);
});

test('dependent objectives wait for verified implementation reconciled into the source', async t => {
  const f = await fixture(t), first = await f.objective('Prerequisite'), second = await f.objective('Dependent',{dependencies:[first.id]});
  await assert.rejects(f.start(second),error=>error.status===409&&/prerequisite/i.test(error.message));
  const run = await f.settled(await f.start(first)); assert.equal(run.status,'completed');
  await assert.rejects(f.start(second),error=>error.status===409&&/reconciled/i.test(error.message));
  await f.control(run,'reconcile');
  const followup = await f.settled(await f.start(second)); assert.equal(followup.status,'completed');
});

test('dirty source is preserved and blocks setup before any provider invocation', async t => {
  const f = await fixture(t), objective = await f.objective();
  await writeFile(join(f.repo,'README.md'),'User uncommitted changes\n');
  const run = await f.settled(await f.start(objective));
  assert.equal(run.status,'blocked'); assert.match(run.reason,/uncommitted/); assert.equal(f.calls.length,0);
  assert.equal(await readFile(join(f.repo,'README.md'),'utf8'),'User uncommitted changes\n');
});

test('provider failure pauses with preserved evidence; unknown cost is not counted as measured consumption', async t => {
  const f = await fixture(t,{provider:async()=>{throw new Error('Provider sign-in unavailable.');}}), objective = await f.objective();
  const run = await f.settled(await f.start(objective));
  assert.equal(run.status,'paused'); assert.equal(run.stages[0].status,'failed'); assert.match(run.reason,/sign-in/);
  assert.equal(run.consumption.providerCalls.claude,1); assert.equal(run.consumption.unknownCostStages,1);
  assert.equal(run.consumption.knownReportedCostCents,0); assert.equal(run.acceptance.status,'pending');
});

test('pause and cancellation interrupt only the selected run; scope changes invalidate recovery approval', async t => {
  let entered;
  const ready = new Promise(resolve=>{entered=resolve;});
  const f = await fixture(t,{provider:async({signal})=>{entered();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('Stopped'),{name:'AbortError'})),{once:true}));}}), objective = await f.objective();
  const run = await f.start(objective); await ready; await f.control(run,'pause');
  const paused = await f.settled(run); assert.equal(paused.status,'paused'); assert.equal(paused.stages[0].status,'interrupted');
  await f.command('updateObjective',{id:objective.id,changes:{requiredChanges:['Different approved scope']}});
  await assert.rejects(f.control(run,'resume'),error=>error.status===403);
  await f.control(run,'cancel'); assert.equal(f.engine.read().runs[0].status,'cancelled');
});

test('exhausted stage allocations do not trigger extra cycles or report failing acceptance as complete', async t => {
  const f = await fixture(t,{config:{maxCycles:1,maxStages:3},provider:async()=>({result:stageResult([]),measured:null})}), objective = await f.objective();
  const run = await f.settled(await f.start(objective));
  assert.notEqual(run.status,'completed'); assert.equal(run.stages.length,3); assert.equal(run.acceptance.status,'failed');
  assert.equal(f.calls.length,3); assert.ok(['paused','exhausted'].includes(run.status));
});

test('monetary ceilings with unexposed Codex subscription cost are refused before work', async t => {
  const f = await fixture(t,{config:{maxReportedCostCents:10}}), objective = await f.objective();
  await assert.rejects(f.start(objective),error=>error.status===409&&/cannot be enforced/i.test(error.message));
  assert.equal(f.calls.length,0);
});

test('rollback preserves a rescue branch and only changes the isolated worktree', async t => {
  const f = await fixture(t), objective = await f.objective(), run = await f.settled(await f.start(objective));
  const rolled = await f.control(run,'rollback');
  assert.equal(rolled.status,'paused'); assert.equal(await git(run.workspace,'rev-parse','HEAD'),run.baseCommit);
  assert.ok(rolled.rollback.rescueBranch); assert.equal(await git(f.repo,'rev-parse',rolled.rollback.rescueBranch),rolled.rollback.rescueCommit);
  assert.equal(await stat(join(f.repo,'feature.txt')).then(()=>true).catch(()=>false),false);
});

test('manual acceptance requires concrete owner evidence after execution and independent review', async t => {
  const f = await fixture(t), objective = await f.objective('Manual owner review', { acceptanceCriteria:[
    {id:'file',kind:'command',description:'Feature exists',command:['/usr/bin/test','-f','feature.txt']},
    {id:'manual',kind:'manual',description:'Owner confirms intended behavior'},
  ] });
  const run = await f.settled(await f.start(objective));
  assert.equal(run.status,'paused');assert.equal(run.acceptance.status,'manual-required');
  assert.deepEqual(run.stages.map(stage=>stage.type),['P','E','R']);
  await assert.rejects(f.engine.control({runId:run.id,action:'attestAcceptance',criterionId:'file',evidence:'claimed',expectedVersion:f.engine.read().version,requestId:'attest_wrong_criterion'}),error=>error.status===400);
  await assert.rejects(f.engine.control({runId:run.id,action:'attestAcceptance',criterionId:'manual',evidence:' ',expectedVersion:f.engine.read().version,requestId:'attest_empty_evidence'}),error=>error.status===400);
  const approved = await f.engine.control({runId:run.id,action:'attestAcceptance',criterionId:'manual',evidence:'Opened the implemented fixture and confirmed the required file content.',expectedVersion:f.engine.read().version,requestId:'attest_valid_evidence'});
  assert.equal(approved.status,'completed');assert.equal(approved.acceptance.verified,true);
  assert.equal(approved.acceptance.checks.find(check=>check.id==='manual').source,'owner-attestation');
});

test('verified execution still runs a configured independent review before completion', async t => {
  const f=await fixture(t), objective=await f.objective(), run=await f.settled(await f.start(objective));
  assert.equal(run.stages.find(stage=>stage.type==='E').verification.status,'passed');
  assert.equal(run.stages.at(-1).type,'R');assert.equal(run.status,'completed');
  assert.notEqual(run.stages[1].id,run.stages[2].id);
});

test('request to return to planning pauses before an unapproved next execution stage', async t => {
  const f=await fixture(t,{provider:async options=>({result:{...stageResult([]),recommendedNextAction:options.context.stage.type==='P'?'return to planning':'continue'},measured:null})});
  const objective=await f.objective(),run=await f.settled(await f.start(objective));
  assert.equal(run.status,'paused');assert.equal(run.stages.length,1);assert.equal(run.recommendation.action,'plan');
  assert.match(run.reason,/planning|design/i);
});

test('recovery rejects stale process identity even when that numeric PID is currently alive', async t => {
  const f=await fixture(t),objective=await f.objective(),id='stale_pid_run';
  await f.engine.transaction(state=>{state.runs.push({id,objectiveId:objective.id,status:'running',version:1,ownerPid:process.pid,ownerIdentity:'invalid-old-process-start',childPid:null});});
  await f.engine.recover();
  assert.equal(f.engine.read().runs.find(run=>run.id===id).status,'interrupted');
  assert.equal(f.calls.length,0,'restart never replays the uncertain stage');
});

test('an active approval with parallel limit one prevents a new objective with a larger limit', async t => {
  let entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,{provider:async({signal})=>{entered();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('Stopped')),{once:true}));}});
  const first=await f.objective('Serial allocation'),second=await f.objective('Larger later allocation');
  await f.command('configureObjective',{id:first.id,config:configuration({maxParallelObjectives:1})});await f.command('approveObjective',{id:first.id});
  const run=await f.start(first);await ready;
  await assert.rejects(f.start(second),error=>error.status===409&&/parallel/i.test(error.message));
  await f.control(run,'cancel');await f.settled(run);
});

test('terminal run controls are rejected and exact control retries replay without a second change', async t => {
  const f=await fixture(t),objective=await f.objective(),run=await f.settled(await f.start(objective));
  await assert.rejects(f.control(run,'cancel'),error=>error.status===409);
  const input={runId:run.id,action:'rollback',expectedVersion:f.engine.read().version,requestId:'stable_rollback_request'};
  const first=await f.engine.control(input),version=f.engine.read().version,replayed=await f.engine.control(input);
  assert.deepEqual(replayed,first);assert.equal(f.engine.read().version,version);
  await assert.rejects(f.engine.control({...input,action:'cancel'}),error=>error.status===409);
});

test('reconciliation rejects source edits that arrive while the candidate is being verified', async t => {
  const f=await fixture(t),objective=await f.objective(),run=await f.settled(await f.start(objective));
  const sourceHead=await git(f.repo,'rev-parse','HEAD'),verify=f.engine.verify.bind(f.engine);
  f.engine.verify=async(...args)=>{const result=await verify(...args);if(args[1].includes('orchestration-reconciliation'))await writeFile(join(f.repo,'README.md'),'Concurrent user changes\n');return result;};
  await assert.rejects(f.control(run,'reconcile'),error=>error.status===409&&/Source changed/.test(error.message));
  assert.equal(await git(f.repo,'rev-parse','HEAD'),sourceHead);
  assert.equal(await readFile(join(f.repo,'README.md'),'utf8'),'Concurrent user changes\n');
  assert.equal(await stat(join(f.repo,'feature.txt')).then(()=>true).catch(()=>false),false);
});

test('independent objectives execute concurrently in separate real worktrees', async t => {
  let firstEntered, secondEntered, release;
  const firstReady=new Promise(resolve=>{firstEntered=resolve;}),secondReady=new Promise(resolve=>{secondEntered=resolve;}),continueStages=new Promise(resolve=>{release=resolve;});
  let planning=0;
  const f=await fixture(t,{provider:async options=>{
    if(options.context.stage.type==='P') {planning++;if(planning===1)firstEntered();else secondEntered();await continueStages;}
    const changes=options.context.stage.type==='E'?['feature.txt']:[];
    if(changes.length)await writeFile(join(options.workspace,'feature.txt'),'Parallel isolated implementation\n');
    return {result:stageResult(changes),measured:null};
  }});
  const first=await f.objective('Independent one'),second=await f.objective('Independent two');
  const a=await f.start(first);await firstReady;const b=await f.start(second);await secondReady;
  assert.equal(f.engine.active.size,2);
  const running=f.engine.read().runs;assert.notEqual(running[0].workspace,running[1].workspace);assert.notEqual(running[0].branch,running[1].branch);
  release();const results=await Promise.all([f.settled(a),f.settled(b)]);
  assert.ok(results.every(run=>run.status==='completed'));
  assert.ok(results.every(run=>run.acceptance.status==='passed'));
  assert.equal(await stat(join(f.repo,'feature.txt')).then(()=>true).catch(()=>false),false);
});

test('resume applies the same approved parallel allocation as a new run', async t => {
  const f=await fixture(t,{config:{maxParallelObjectives:1}});
  f.engine.launch=()=>{}; // Exercise atomic admission without starting a participant.
  const a=await f.objective('Paused serial objective'),b=await f.objective('Active serial objective');
  const first=await f.start(a);await f.control(first,'pause');
  await f.start(b);
  await assert.rejects(f.control(first,'resume'),error=>error.status===409&&/parallel-objective allocation/.test(error.message));
  assert.equal(f.engine.read().runs.filter(run=>['queued','running'].includes(run.status)).length,1);
  assert.equal(f.engine.read().runs.find(run=>run.id===first.id).status,'paused');
});

test('acceptance-generated files are preserved but cannot prove an uncommitted implementation complete', async t => {
  const f=await fixture(t,{config:{sequence:[{type:'E',agent:'codex'}],maxCycles:1,maxStages:1}});
  const objective=await f.objective('Generated acceptance artifact',{acceptanceCriteria:[
    {id:'generate',kind:'command',description:'Generate the artifact',command:['/bin/sh','-c','printf artifact > generated.txt']},
    {id:'artifact',kind:'file',description:'Artifact is present in the deliverable',path:'generated.txt'},
  ]});
  const sourceHead=await git(f.repo,'rev-parse','HEAD'),run=await f.settled(await f.start(objective));
  assert.notEqual(run.status,'completed');assert.equal(run.acceptance.status,'failed');
  assert.equal(run.acceptance.verified,false);assert.equal(run.acceptance.integrity.status,'failed');
  assert.equal(run.acceptance.checks.find(check=>check.id==='artifact').status,'failed');
  assert.match(run.acceptance.checks.find(check=>check.id==='artifact').reason,/Git checkpoint/);
  assert.equal(await readFile(join(run.workspace,'generated.txt'),'utf8'),'artifact');
  await assert.rejects(f.control(run,'reconcile'),error=>error.status===409);
  assert.equal(await git(f.repo,'rev-parse','HEAD'),sourceHead);
  assert.equal(await stat(join(f.repo,'generated.txt')).then(()=>true).catch(()=>false),false);
});

test('reconciliation refuses verification mutations instead of merging a different tree from the one tested', async t => {
  const f=await fixture(t),objective=await f.objective(),run=await f.settled(await f.start(objective));
  const sourceHead=await git(f.repo,'rev-parse','HEAD'),verify=f.engine.verificationRunner;
  f.engine.verificationRunner=async options=>{
    if(options.workspace.includes('orchestration-reconciliation'))await writeFile(join(options.workspace,'generated.txt'),'Candidate verification side effect\n');
    return verify(options);
  };
  await assert.rejects(f.control(run,'reconcile'),error=>error.status===409&&/failed acceptance/.test(error.message));
  assert.equal(await git(f.repo,'rev-parse','HEAD'),sourceHead);
  const receipt=f.engine.read().runs.find(item=>item.id===run.id).reconciliation;
  assert.equal(receipt.status,'blocked');assert.ok(receipt.candidate);
  assert.equal(await readFile(join(receipt.candidate,'generated.txt'),'utf8'),'Candidate verification side effect\n');
  assert.equal(f.engine.read().objectives.find(item=>item.id===objective.id).implementationStatus,'implemented');
});

test('unavailable verification sandbox leaves acceptance unverified and never completes the run', async t => {
  const f=await fixture(t,{config:{sequence:[{type:'E',agent:'codex'}],maxCycles:1,maxStages:1},verificationRunner:async()=>{throw Object.assign(new Error('Verification sandbox unavailable; no host fallback.'),{name:'VerificationSandboxError',code:'EPERM'});}});
  const objective=await f.objective('Sandbox denied'),run=await f.settled(await f.start(objective));
  assert.notEqual(run.status,'completed');assert.equal(run.acceptance.status,'failed');
  assert.equal(run.acceptance.verified,false);assert.equal(run.acceptance.checks[0].verified,false);
  assert.match(run.acceptance.checks[0].output,/no host fallback/);
});

test('manual attestation cannot override failed Git integrity evidence', async t => {
  const f=await fixture(t,{config:{sequence:[{type:'E',agent:'codex'}],maxCycles:1,maxStages:1}});
  const objective=await f.objective('Attestation preserves integrity failure',{acceptanceCriteria:[
    {id:'generated',kind:'command',description:'A check that dirties the tree',command:['/bin/sh','-c','printf output > generated.txt']},
    {id:'manual',kind:'manual',description:'Owner reviews behavior'},
  ]});
  const run=await f.settled(await f.start(objective));assert.equal(run.acceptance.integrity.status,'failed');
  const attested=await f.engine.control({runId:run.id,action:'attestAcceptance',criterionId:'manual',evidence:'Reviewed the fixture behavior.',expectedVersion:f.engine.read().version,requestId:'attest_failed_integrity'});
  assert.notEqual(attested.status,'completed');assert.equal(attested.acceptance.status,'failed');assert.equal(attested.acceptance.verified,false);
});
