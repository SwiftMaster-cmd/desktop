import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, chmodSync, readFileSync } from 'node:fs';
import { stat, realpath, mkdir } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { emptyOrchestration, mutateOrchestration, isApprovalCurrent } from '../src/development-orchestration.mjs';
import { recommendStrategy, reassessStrategy } from '../src/development-strategy.mjs';
import { resources } from './resources.mjs';
// Live provider allowances (Resource Intelligence); empty when unavailable, never fabricated.
const liveAllowances = () => { try { return resources()?.allowances() ?? {}; } catch { return {}; } };
import { createAgentCoordination } from './agent-coordination.mjs';
import { DevelopmentStageProviders } from './development-stage-providers.mjs';
import { runVerificationCommand } from './development-verification.mjs';

const exec = promisify(execFile);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const live = run => ['queued','running'].includes(run.status);
const assertParallelAllocation = (state, config, exceptRunId = null) => {
  const active = state.runs.filter(run => run.id !== exceptRunId && live(run));
  const limit = Math.min(config.maxParallelObjectives, ...active.map(run => run.configSnapshot?.maxParallelObjectives ?? 1));
  if (active.length >= limit) fail(409, 'The approved parallel-objective allocation is full.');
};
const iso = () => new Date().toISOString();
const within = (root, path) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };
const git = async (cwd, ...args) => (await exec('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000, maxBuffer: 2_000_000 })).stdout.trim();
const remoteIdentity=async cwd=>{try{return createHash('sha256').update(await git(cwd,'remote','get-url','--push','--all','origin')).digest('hex');}catch{return null;}};
const identity = pid => { try { const text=readFileSync('/proc/'+pid+'/stat','utf8');return text.slice(text.lastIndexOf(')')+2).split(' ')[19]; } catch {return null;} };
const alive = (pid,expected) => { if (!pid) return false; try { process.kill(pid, 0); const actual=identity(pid);return !expected||!actual||actual===expected; } catch (e) { return e.code !== 'ESRCH'; } };

export class DevelopmentEngine extends EventEmitter {
  constructor(env, { providers = new DevelopmentStageProviders(env), coordination, verificationRunner = runVerificationCommand } = {}) {
    super(); this.env = env; this.providers = providers; this.verificationRunner = verificationRunner; this.active = new Map(); this.closed = false; this.chain = Promise.resolve(); this.releaseTimers=new Map(); this.releaseWork=new Set();
    mkdirSync(env.DATA_DIR, { recursive: true, mode: 0o700 });
    const file = join(env.DATA_DIR, 'development-orchestration.sqlite');
    this.db = new DatabaseSync(file); chmodSync(file, 0o600);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS orchestration_state(id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL);');
    this.coordination = coordination ?? createAgentCoordination({ dataDir: env.DATA_DIR });
    if (!this.db.prepare('SELECT id FROM orchestration_state WHERE id=1').get()) this.db.prepare('INSERT OR IGNORE INTO orchestration_state VALUES(1,?)').run(JSON.stringify(emptyOrchestration()));
  }
  read() { return JSON.parse(this.db.prepare('SELECT data FROM orchestration_state WHERE id=1').get().data); }
  transaction(fn) {
    const work = this.chain.then(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const state = this.read(), result = await fn(state);
        const text = JSON.stringify(state); if (Buffer.byteLength(text) > 7_000_000) fail(413, 'The execution archive is full; export it before starting more work.');
        this.db.prepare('UPDATE orchestration_state SET data=? WHERE id=1').run(text); this.db.exec('COMMIT');
        this.emit('snapshot'); return result;
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    });
    this.chain = work.catch(() => {}); return work;
  }
  event(state, type, details) {
    const run=state.runs.find(r=>r.id===details.runId),objective=state.objectives.find(o=>o.id===(details.objectiveId??run?.objectiveId));
    const stage=type.startsWith('stage-')?run?.stages.at(-1):null,id=randomUUID();
    state.version++;state.events.push({schemaVersion:1,id,eventId:id,sequence:state.events.length+1,at:iso(),type,source:'development-engine',planVersion:objective?.planVersion??null,configurationDigest:objective?.approval?.scopeHash??null,stageId:stage?.id??null,evidenceReferences:stage?[{runId:run.id,stageId:stage.id,artifact:stage.artifact??null,checkpoint:stage.checkpoint??null}]:[],...details});
  }
  async command(command) {
    return this.transaction(async state => {
      if (['updateObjective','configureObjective'].includes(command.action) && state.runs.some(run => run.objectiveId === command.id && live(run))) fail(409, 'Pause the objective before changing its approved scope.');
      const changed = await mutateOrchestration(state, command, { actor: 'owner', now: iso() });
      for (const key of Object.keys(state)) delete state[key]; Object.assign(state, changed.state);
      return { result: changed.result, replayed: changed.replayed, version: state.version };
    });
  }
  snapshot() {
    const state = this.read();
    const releases=state.runs.filter(r=>r.integrating&&alive(r.releaseOwnerPid,r.releaseOwnerIdentity)).map(r=>r.id);
    const gitOperations=state.runs.filter(r=>r.gitOperation?.status==='running'&&(!r.gitOperation.ownerPid||alive(r.gitOperation.ownerPid,r.gitOperation.ownerIdentity))).map(r=>r.id);
    return { state, runtime: { available: !this.closed, activeRunIds: [...new Set([...this.active.keys(),...releases,...gitOperations])], activeReleaseRunIds:releases, activeGitRunIds:gitOperations, executionLocation: 'owner-laptop', autoDeployment: false }, recommendations: Object.fromEntries(state.objectives.map(objective => [objective.id, recommendStrategy(objective, { preferences: state.preferences, allowances: liveAllowances(), history: state.runs.flatMap(r => r.stages??[]) })])) };
  }
  async recover() {
    await this.transaction(state => {
      for (const run of state.runs.filter(live)) {
        if (alive(run.ownerPid,run.ownerIdentity)) continue;
        // A detached participant may still be alive. Preserve its ownership and require cancellation/recovery.
        run.status = 'interrupted'; run.reason = alive(run.childPid,run.childIdentity) ? 'Service restarted while its participant may still be running. Cancel it before recovery.' : 'Service restarted. No stage was automatically retried.';
        run.version++; this.event(state, 'run-interrupted', { runId: run.id, objectiveId: run.objectiveId, reason: run.reason });
      }
      for(const run of state.runs.filter(r=>r.status==='completed'&&r.integrating&&!alive(r.releaseOwnerPid,r.releaseOwnerIdentity))){run.integrating=false;if(run.gitOperation?.status==='running')run.gitOperation.status='interrupted';this.event(state,'integration-interrupted',{runId:run.id,objectiveId:run.objectiveId});}
      for(const run of state.runs.filter(r=>r.gitOperation?.status==='running'&&r.gitOperation.ownerPid&&!alive(r.gitOperation.ownerPid,r.gitOperation.ownerIdentity))){run.gitOperation.status='interrupted';this.event(state,'git-operation-interrupted',{runId:run.id,objectiveId:run.objectiveId});}
    });
    for(const run of this.read().runs.filter(r=>r.status==='completed'))this.scheduleIntegration(run.id);
  }
  async start({ objectiveId, expectedVersion, requestId }) {
    let launch = false;
    const run = await this.transaction(state => {
      const previous = state.runs.find(r => r.requestId === requestId);
      if (previous) { if (previous.objectiveId !== objectiveId) fail(409, 'This request belongs to another objective.'); return structuredClone(previous); }
      if (!/^[\w-]{8,100}$/.test(requestId ?? '')) fail(400, 'Supply a stable execution request ID.');
      if (state.version !== expectedVersion) fail(409, 'Development changed. Refresh before starting.');
      const objective = state.objectives.find(o => o.id === objectiveId);
      if (!objective) fail(404, 'Objective not found.');
      if (!isApprovalCurrent(objective)) fail(403, 'Approve this exact objective, acceptance criteria, sequence and resource allocation first.');
      if (state.runs.some(r => r.objectiveId === objectiveId && ['queued','running','paused','interrupted'].includes(r.status))) fail(409, 'This objective already has an unfinished run. Resume or cancel that run.');
      for (const id of objective.dependencies) {
        const dependency = state.objectives.find(o => o.id === id);
        if (dependency?.verificationStatus !== 'passed' || dependency?.implementationStatus !== 'integrated') fail(409, 'A prerequisite has not been verified and reconciled into the source project.');
      }
      const config = objective.config;
      assertParallelAllocation(state, config);
      if (config.maxReportedCostCents !== null && config.maxReportedCostCents !== undefined && config.sequence.some(s => s.agent === 'codex')) fail(409, 'A monetary ceiling cannot be enforced for Codex subscription usage because native cost is unavailable. Use an approved call/time allocation or a metered provider integration.');
      const created = { id: randomUUID(), requestId, objectiveId, status: 'queued', version: 1, ownerPid: process.pid, ownerIdentity:identity(process.pid), childPid: null, childIdentity:null, createdAt: iso(), updatedAt: iso(), cycle: 1, stageIndex: 0, cycles: [], stages: [], configSnapshot: structuredClone(config), approvalPlanVersion: objective.planVersion, checkpoints: [], consumption: { providerCalls: {codex:0,claude:0}, elapsedMs:0, knownInputTokens:0, knownOutputTokens:0, knownReportedCostCents:0, unknownTokenStages:0, unknownCostStages:0 }, acceptance: {status:'pending',verified:false,checks:[]}, reason:'Owner-approved execution queued.' };
      state.runs.push(created); objective.status = 'running'; this.event(state, 'run-authorized', { runId: created.id, objectiveId, approvalPlanVersion: objective.planVersion }); launch = true; return structuredClone(created);
    });
    if (launch) this.launch(run.id); return run;
  }
  launch(id) {
    if (this.active.has(id)) return;
    const controller = new AbortController(); this.active.set(id, controller);
    this.execute(id, controller.signal).catch(async error => { await this.updateRun(id, run => { if (live(run)) { run.status = 'failed'; run.reason = error.message; } }); }).finally(() => this.active.delete(id));
  }
  async updateRun(id, fn, type = 'run-updated') {
    return this.transaction(state => { const run = state.runs.find(r => r.id === id); if (!run) fail(404, 'Run not found.'); fn(run, state); run.version++; run.updatedAt = iso(); this.event(state, type, {runId:id,objectiveId:run.objectiveId,status:run.status,reason:run.reason}); return structuredClone(run); });
  }
  async workspace(run, objective) {
    if (run.workspace) return run;
    const source = await realpath(objective.repoPath);
    if (await git(source, 'status', '--porcelain=v1', '--untracked-files=all')) fail(409, 'The source checkout has uncommitted work. Preserve it with a commit before starting an isolated objective.');
    const root = await realpath(await git(source, 'rev-parse', '--show-toplevel'));
    if (root !== source) fail(400, 'Select the repository root for an orchestration objective.');
    const base = await git(source, 'rev-parse', 'HEAD'), branch = 'orchestration/' + run.id;
    const workspace = join(this.env.DATA_DIR, 'orchestration-worktrees', run.id);
    await mkdir(join(this.env.DATA_DIR, 'orchestration-worktrees'), {recursive:true,mode:0o700});
    await git(source, 'worktree', 'add', '-b', branch, workspace, base);
    const sourceBranch=await git(source,'branch','--show-current');
    const sourceRemoteFingerprint=await remoteIdentity(source);
    return this.updateRun(run.id, r => Object.assign(r, {sourceRepo:source,sourceBranch,sourceRemoteFingerprint,baseCommit:base,workspace,branch,status:'running',reason:'Working in an isolated branch.'}), 'workspace-created');
  }
  async checkpoint(run, label) {
    const branch = await git(run.workspace, 'branch', '--show-current'); if (branch !== run.branch) fail(409, 'The isolated branch changed; checkpointing stopped.');
    if (await git(run.workspace, 'status', '--porcelain=v1', '--untracked-files=all')) {
      await git(run.workspace, 'add', '--all');
      await git(run.workspace, '-c','user.name=Desktop Orchestration','-c','user.email=desktop@localhost','commit','-m',label);
    }
    return git(run.workspace, 'rev-parse', 'HEAD');
  }
  async verify(objective, workspace, signal, attestations = []) {
    const checks = [];
    const verifiedCommit = await git(workspace, 'rev-parse', 'HEAD');
    const before = await git(workspace, 'status', '--porcelain=v1', '--untracked-files=all');
    if (before) return {status:'failed',verified:false,checkedAt:iso(),checks:[],integrity:{status:'failed',reason:'The verification workspace has uncommitted changes. Checkpoint implementation changes before acceptance.',changes:before.slice(0,8000)}};
    for (const criterion of objective.acceptanceCriteria) {
      if (signal.aborted) throw Object.assign(new Error('Verification cancelled.'), {name:'AbortError'});
      const started = performance.now();
      if (criterion.kind === 'manual') {
        const attestation = attestations.find(item=>item.criterionId===criterion.id);
        checks.push({id:criterion.id,kind:'manual',status:attestation?'passed':'manual-required',verified:!!attestation,source:attestation?'owner-attestation':null,evidence:attestation?.evidence??null,description:criterion.description}); continue;
      }
      if (criterion.kind === 'file') {
        const file = resolve(workspace, criterion.path);
        if (!within(workspace, file)) fail(400, 'Acceptance file checks must stay inside the isolated project.');
        const canonical = await realpath(file).catch(() => file);
        const tracked = await git(workspace, 'ls-files', '--error-unmatch', '--', criterion.path).then(()=>true).catch(()=>false);
        const passed = tracked && within(workspace, canonical) && await stat(file).then(s => s.isFile()).catch(() => false);
        checks.push({id:criterion.id,kind:'file',path:criterion.path,status:passed?'passed':'failed',verified:true,...(!tracked?{reason:'Acceptance files must be captured in the verified Git checkpoint.'}:{}),elapsedMs:Math.round(performance.now()-started)}); continue;
      }
      if (criterion.kind !== 'command' || !Array.isArray(criterion.command) || !criterion.command.length) fail(400, 'Unsupported acceptance criterion.');
      let exitCode = 0, output = '', verified = true;
      try { const result = await this.verificationRunner({command:criterion.command,workspace,timeoutMs:objective.config.stageTimeoutMs,signal}); output = String(result.stdout ?? '') + String(result.stderr ?? ''); }
      catch (e) { if (signal.aborted) throw e; exitCode = Number.isInteger(e.code) ? e.code : -1; verified = e.name !== 'VerificationSandboxError'; output = String(e.stdout ?? '') + String(e.stderr ?? '') + (e.name === 'VerificationSandboxError' ? '\n' + e.message : typeof e.code === 'string' ? '\n' + e.code : ''); }
      checks.push({id:criterion.id,kind:'command',command:criterion.command,status:exitCode===0?'passed':'failed',verified,exitCode,output:output.slice(-8000),elapsedMs:Math.round(performance.now()-started)});
    }
    const after = await git(workspace, 'status', '--porcelain=v1', '--untracked-files=all');
    const sameCommit = await git(workspace, 'rev-parse', 'HEAD') === verifiedCommit;
    const integrity = {status:!after&&sameCommit?'passed':'failed',commit:verifiedCommit,...(after||!sameCommit?{reason:'Acceptance commands changed the verified Git tree. Changes were preserved; checkpoint them and rerun acceptance before reconciliation.',changes:after.slice(0,8000)}:{})};
    return {status:integrity.status==='failed'||checks.some(c=>c.status==='failed')?'failed':checks.some(c=>c.status==='manual-required')?'manual-required':'passed',verified:integrity.status==='passed'&&checks.length>0&&checks.every(c=>c.verified),checkedAt:iso(),checks,integrity};
  }
  async execute(id, signal) {
    let run = this.read().runs.find(r => r.id === id), objective = this.read().objectives.find(o => o.id === run.objectiveId);
    try { run = await this.workspace(run, objective); }
    catch (e) { await this.updateRun(id, r => {r.status='blocked';r.reason=e.message;}); return; }
    while (!this.closed && !signal.aborted) {
      const state = this.read(); run = state.runs.find(r => r.id === id); objective = state.objectives.find(o => o.id === run.objectiveId);
      if (!live(run)) { if (run.status==='completed'&&run.acceptance?.status==='passed') this.scheduleIntegration(id); return; }
      if (!isApprovalCurrent(objective) || run.approvalPlanVersion !== objective.planVersion) { await this.updateRun(id,r=>{r.status='paused';r.reason='Objective approval changed. Reapprove its current scope.';}); return; }
      const cfg = run.configSnapshot;
      if (run.stages.length >= cfg.maxStages || run.cycle > cfg.maxCycles || run.consumption.elapsedMs >= cfg.maxDurationMs) { await this.updateRun(id,r=>{r.status='exhausted';r.reason='The approved cycle, stage or time allocation is exhausted.';}); return; }
      const assigned = cfg.sequence[run.stageIndex];
      if (run.consumption.providerCalls[assigned.agent] >= cfg.providerCallLimits[assigned.agent]) { await this.updateRun(id,r=>{r.status='paused';r.reason='The approved provider-call allocation is exhausted.';}); return; }
      const stage = {id:randomUUID(),cycle:run.cycle,index:run.stageIndex,type:assigned.type,agent:assigned.agent,status:'running',startedAt:iso()};
      let task;
      try { task = this.coordination.start({id:stage.id,provider:stage.agent,title:objective.title + ' · ' + stage.type,cwd:run.workspace,mode:stage.type==='E'?'edit':'read-only'}); }
      catch (e) { await this.updateRun(id,r=>{r.status='blocked';r.reason=e.message;}); return; }
      await this.updateRun(id,r=>{r.status='running';r.stages.push(stage);r.consumption.providerCalls[stage.agent]++;r.cycles[run.cycle-1]??={index:run.cycle,status:'running',stageIds:[]};r.cycles[run.cycle-1].stageIds.push(stage.id);r.reason=`${stage.type} stage assigned to ${stage.agent}.`;},'stage-started');
      const context = {schema:1,runId:run.id,cycle:run.cycle,branch:run.branch,commit:run.checkpoints.at(-1)?.commit??run.baseCommit,receipt:{id:stage.id},objective,stage,previousDiscoveries:run.stages.slice(-12).map(s=>({id:s.id,agent:s.agent,type:s.type,result:s.result,verification:s.verification,checkpoint:s.checkpoint})),remainingRequirements:run.acceptance.checks.filter(c=>c.status!=='passed'),constraints:{config:cfg,sourceIsReadOnly:true,noDeployment:true},ownership:this.coordination.context(task.id)};
      let output, verification = null, checkpoint = null, error = null;
      const started = performance.now();
      try {
        output = await this.providers.run({context,workspace:run.workspace,artifactsDir:join(this.env.DATA_DIR,'orchestration-artifacts',id),signal,timeoutMs:Math.min(cfg.stageTimeoutMs,cfg.maxDurationMs-run.consumption.elapsedMs),processEnv:{DESKTOP_TASK_ID:task.id,DESKTOP_TASK_TOKEN:task.token,DESKTOP_COORDINATION_DATA:this.env.DATA_DIR},onProcess:pid=>{if(pid)this.coordination.attachProcess(task.id,pid);this.updateRun(id,r=>{r.childPid=pid??null;r.childIdentity=pid?identity(pid):null;}).catch(()=>{});}});
        if (stage.type === 'E') checkpoint = await this.checkpoint(run, 'Orchestration checkpoint ' + stage.id);
        // Only owner-approved commands/files can prove acceptance. Planning alone cannot finish an implementation.
        if (stage.type !== 'P') verification = await this.verify(objective,run.workspace,signal,run.manualEvidence);
      } catch (e) { error = e; }
      const elapsedMs = Math.round(performance.now()-started), measured = output?.measured ?? error?.measured ?? null;
      this.coordination.finish(task.id,signal.aborted?'cancelled':error?'failed':'completed',error?.message??'');
      await this.updateRun(id,(r,s)=>{
        const receipt = r.stages.find(x=>x.id===stage.id);
        Object.assign(receipt,{status:signal.aborted?'interrupted':error?'failed':'completed',finishedAt:iso(),result:output?.result??null,artifact:output?.artifact??null,measured,elapsedMs,checkpoint,verification,error:error?.message??null});
        r.childPid=null;r.consumption.elapsedMs+=elapsedMs;
        // Resource admission performed no model turn; keep it out of stage/usage counters.
        if(error?.name==='ResourceWait'){r.stages=r.stages.filter(x=>x.id!==stage.id);const c=r.cycles[r.cycle-1];if(c)c.stageIds=c.stageIds.filter(x=>x!==stage.id);r.consumption.providerCalls[stage.agent]=Math.max(0,r.consumption.providerCalls[stage.agent]-1);r.status=signal.aborted&&r.status==='cancelled'?'cancelled':'paused';r.reason=signal.aborted?(r.status==='cancelled'?'Cancelled by owner.':'Paused by owner.'):error.message;r.resourceWait=signal.aborted?null:{kind:error.kind??'development',agent:stage.agent,readyAt:error.readyAt??null,since:r.resourceWait?.since??iso()};return;}
        const m=measured??{};
        if(m.inputTokens==null||m.outputTokens==null)r.consumption.unknownTokenStages++;else{r.consumption.knownInputTokens+=m.inputTokens;r.consumption.knownOutputTokens+=m.outputTokens;}
        if(m.costCents==null)r.consumption.unknownCostStages++;else r.consumption.knownReportedCostCents+=m.costCents;
        if(checkpoint)r.checkpoints.push({stageId:stage.id,commit:checkpoint,at:iso()});if(verification)r.acceptance=verification;
        const target=s.objectives.find(o=>o.id===r.objectiveId);
        if(signal.aborted){if(r.status!=='cancelled')r.status='paused';r.reason=r.status==='cancelled'?'Cancelled by owner.':'Paused by owner; the interrupted stage is not automatically retried.';return;}
        if(error){r.status='paused';r.reason=error.message;return;}
        const nextStageIndex=(r.stageIndex+1)%cfg.sequence.length;
        const assessment=reassessStrategy(target,{stage:receipt,run:{...r,nextStageIndex},acceptance:r.acceptance,allowances:liveAllowances(),history:s.runs.flatMap(run=>run.stages),preferences:s.preferences});r.recommendation=assessment;r.reason=assessment.reason;
        const independentReviewRequired = cfg.sequence.some(item=>item.type==='R');
        const reviewed=r.stages.some(item=>item.type==='R'&&item.status==='completed'&&item.result?.unresolvedIssues?.length===0&&item.verification?.status!=='failed');
        const unresolved=receipt.result?.unresolvedIssues??[];
        if(r.acceptance.status==='passed'&&r.acceptance.verified&&(!independentReviewRequired||reviewed)&&!unresolved.length){
          r.status='completed';r.finishedAt=iso();r.reason='All executable acceptance checks passed'+(independentReviewRequired?' and independent review completed.':'.');target.status='verified';target.verificationStatus='passed';target.implementationStatus='implemented';r.cycles[r.cycle-1].status='completed';return;
        }
        if(cfg.maxReportedCostCents!=null&&(r.consumption.unknownCostStages||r.consumption.knownReportedCostCents>=cfg.maxReportedCostCents)){r.status='paused';r.reason='Reported-cost allocation reached or telemetry unavailable.';return;}
        if(['decompose','change-agent','pause-resources','stop'].includes(assessment.action)||assessment.action==='plan'&&cfg.sequence[nextStageIndex].type!=='P'){r.status='paused';return;}
        r.stageIndex++;
        if(r.stageIndex>=cfg.sequence.length){r.cycles[r.cycle-1].status='completed';r.cycle++;r.stageIndex=0;if(r.acceptance.status==='manual-required'){r.status='paused';r.reason='Manual acceptance evidence is still required.';}}
      },'stage-finished');
    }
  }
  releasePolicy(run,state=this.read()){
    const handoff=state.handoffs?.find(h=>h.runId===run.id||run.requestId==='together-run-'+h.id);
    return {integrate:this.env.AUTO_INTEGRATE!=='0'&&(handoff?handoff.authorization?.release?.integrate===true:this.env.AUTO_INTEGRATE==='1'),
      push:this.env.AUTO_PUSH!=='0'&&(handoff?handoff.authorization?.release?.push===true:this.env.AUTO_PUSH==='1')};
  }
  // Automatic source integration/push require captured owner permission; runtime deployment is separate.
  scheduleIntegration(id,attempt=0){
    if(this.closed||attempt>6||this.releaseTimers.has(id))return;
    const state=this.read(),run=state.runs.find(r=>r.id===id);if(!run||!this.releasePolicy(run,state).integrate)return;
    const timer=setTimeout(()=>{this.releaseTimers.delete(id);const work=this.integrateRun(id,attempt).finally(()=>this.releaseWork.delete(work));this.releaseWork.add(work);},attempt?30000:500);
    timer.unref?.();this.releaseTimers.set(id,timer);
  }
  async integrateRun(id,attempt=0){
    if(this.closed)return;
    const state=this.read(),run=state.runs.find(r=>r.id===id);if(!run||run.status!=='completed'||!this.releasePolicy(run,state).integrate)return;
    if(this.active.has(id)){this.scheduleIntegration(id,attempt);return;}
    const policy=this.releasePolicy(run,state);
    if(run.push?.status==='pushed'||run.reconciliation?.status==='integrated'&&!policy.push)return;
    let claimed=false;
    try{
      await this.transaction(s=>{const r=s.runs.find(r=>r.id===id);if(r.integrating&&alive(r.releaseOwnerPid,r.releaseOwnerIdentity))fail(409,'Another integration is active.');
        if(r.status!=='completed'||!r.acceptance?.verified||r.acceptance.status!=='passed')fail(409,'Acceptance is not verified.');
        r.integrating=true;r.releaseOwnerPid=process.pid;r.releaseOwnerIdentity=identity(process.pid);r.integrationError=null;this.event(s,'integration-started',{runId:id,objectiveId:r.objectiveId});claimed=true;});
      if(run.reconciliation?.status!=='integrated')await this.gitControl({runId:id,action:'reconcile',expectedVersion:this.read().version,requestId:'auto-reconcile-'+randomUUID()});
      const done=this.read().runs.find(r=>r.id===id);if(done?.reconciliation?.status!=='integrated')fail(409,'Reconciliation did not confirm integration.');
      let push=this.env.AUTO_PUSH==='0'?{status:'disabled',reason:'AUTO_PUSH=0'}:{status:'not-requested'};
      if(policy.push){
        try{
          const commit=done.reconciliation.commit;
          const latest=this.read(),objective=latest.objectives.find(o=>o.id===done.objectiveId);
          if(!isApprovalCurrent(objective)||objective.planVersion!==done.approvalPlanVersion||!this.releasePolicy(done,latest).push)fail(403,'Release approval changed; push was stopped.');
          if(!done.sourceRemoteFingerprint||await remoteIdentity(done.sourceRepo)!==done.sourceRemoteFingerprint)fail(409,'The push destination changed or was not captured; review it before publishing.');
          if(!done.sourceBranch||await git(done.sourceRepo,'branch','--show-current')!==done.sourceBranch||await git(done.sourceRepo,'rev-parse','HEAD')!==commit||await git(done.sourceRepo,'status','--porcelain=v1','--untracked-files=all'))fail(409,'The source changed after integration; push requires a new check.');
          await git(done.sourceRepo,'push','origin',commit+':refs/heads/'+done.sourceBranch);
          push={status:'pushed',branch:done.sourceBranch,commit};
        }catch(e){push={status:'failed',reason:String(e.stderr||e.message).slice(0,500)};}
      }
      await this.updateRun(id,r=>{r.integrating=false;r.push={...push,at:iso()};r.reason=push.status==='pushed'?'Verified changes integrated and pushed to origin. Runtime deployment is not asserted.':push.status==='failed'?'Changes integrated; push failed: '+push.reason:'Verified changes integrated; push was not requested.';},'integration-finished');
      if(push.status==='failed')this.scheduleIntegration(id,attempt+1);
    }catch(e){
      if(claimed){try{await this.updateRun(id,r=>{r.integrating=false;r.integrationError=String(e.message).slice(0,500);},'integration-failed');this.scheduleIntegration(id,attempt+1);}catch{}}
    }
  }
  async control({runId,action,expectedVersion,requestId,criterionId,evidence}) {
    if (!['pause','resume','cancel','rollback','reconcile','attestAcceptance'].includes(action)) fail(400,'Unknown run control.');
    if (action==='attestAcceptance') return this.attest({runId,expectedVersion,criterionId,evidence,requestId});
    if (['rollback','reconcile'].includes(action)) return this.gitControl({runId,action,expectedVersion,requestId});
    if(!/^[\w-]{8,100}$/.test(requestId??''))fail(400,'Supply a stable run-control request ID.');
    let act=false;
    const key='control_'+requestId,fingerprint=JSON.stringify([runId,action]);
    const run=await this.transaction(state=>{
      const previous=Object.hasOwn(state.operations,key)?state.operations[key]:null;
      if(previous){if(previous.fingerprint!==fingerprint)fail(409,'This control request belongs to another action.');return structuredClone(previous.result);}
      if(state.version!==expectedVersion)fail(409,'Development changed. Refresh before controlling this run.');
      const r=state.runs.find(r=>r.id===runId);if(!r)fail(404,'Run not found.');
      if(action==='resume'){
        const objective=state.objectives.find(o=>o.id===r.objectiveId);if(!isApprovalCurrent(objective)||objective.planVersion!==r.approvalPlanVersion)fail(403,'Current objective scope requires approval.');
        if(!['paused','interrupted','blocked','exhausted'].includes(r.status))fail(409,'This run cannot be resumed.');
        // Resume after a spent budget grants one more pass of the same sequence (bounded), so it can finish instead of dead-ending.
        if(r.status==='exhausted'||/allocation is exhausted/i.test(r.reason||'')){
          const c=r.configSnapshot,n=c.sequence.length;
          if(c.maxStages+n>24)fail(409,'This run has used its maximum extended budget. Cancel and send a new handoff.');
          c.maxStages+=n;c.maxCycles+=1;for(const k of Object.keys(c.providerCallLimits||{}))c.providerCallLimits[k]+=n;
          if(r.cycle>c.maxCycles)r.cycle=c.maxCycles;r.extensions=(r.extensions||0)+1;
        }
        if(alive(r.childPid,r.childIdentity))fail(409,'The previous stage process is still alive. Cancel it before recovery.');
        if(this.active.has(runId))fail(409,'The previous stage is still stopping.');
        assertParallelAllocation(state, r.configSnapshot, runId);
        r.status='queued';r.ownerPid=process.pid;r.ownerIdentity=identity(process.pid);r.reason=r.resourceWait&&String(requestId).startsWith('resq-')?'Resumed automatically: allowance is available.':'Owner explicitly resumed the checkpoint.';r.resourceWait=null;
      }else{if(!['queued','running','paused','interrupted','blocked'].includes(r.status))fail(409,'This run has already ended.');r.status=action==='cancel'?'cancelled':'paused';r.resourceWait=null;r.reason=action==='cancel'?'Cancelled by owner.':'Paused by owner.';}
      r.version++;this.event(state,'run-'+action,{runId,objectiveId:r.objectiveId,requestId});state.operations[key]={fingerprint,result:structuredClone(r)};act=true;return structuredClone(r);
    });
    if(!act)return run;
    if(action==='resume')this.launch(runId);else {
      this.active.get(runId)?.abort();
      // Recovery can find an orphaned native participant; cancellation is explicitly scoped to it.
      if(run.childPid&&!this.active.has(runId)&&alive(run.childPid,run.childIdentity))try{process.kill(-run.childPid,'SIGTERM');}catch{}
    }return run;
  }
  async attest({runId,expectedVersion,criterionId,evidence,requestId}) {
    if(typeof evidence!=='string'||!evidence.trim()||evidence.length>4000)fail(400,'Supply concrete owner verification evidence.');
    if(!/^[\w-]{8,100}$/.test(requestId??''))fail(400,'Supply a stable verification request ID.');
    const key='attest_'+requestId,fingerprint=JSON.stringify([runId,criterionId,evidence]);
    const result=await this.transaction(state=>{
      const prior=Object.hasOwn(state.operations,key)?state.operations[key]:null;if(prior){if(prior.fingerprint!==fingerprint)fail(409,'This verification request belongs to different evidence.');return structuredClone(prior.result);}
      if(state.version!==expectedVersion)fail(409,'Development changed. Refresh before attesting.');
      const run=state.runs.find(r=>r.id===runId),objective=state.objectives.find(o=>o.id===run?.objectiveId);
      if(!run||live(run)||this.active.has(runId))fail(409,'Finish or pause the current stage before owner verification.');
      if(['failed','cancelled'].includes(run.status))fail(409,'A failed or cancelled run cannot be completed by manual evidence.');
      if(!isApprovalCurrent(objective)||run.approvalPlanVersion!==objective.planVersion)fail(403,'The objective scope changed; current approval is required.');
      if(!objective.acceptanceCriteria.some(c=>c.id===criterionId&&c.kind==='manual'))fail(400,'Only declared manual criteria accept owner attestations.');
      run.manualEvidence=[...(run.manualEvidence??[]).filter(e=>e.criterionId!==criterionId),{criterionId,evidence:evidence.trim(),at:iso(),source:'owner'}];
      const check=run.acceptance.checks.find(c=>c.id===criterionId);if(check)Object.assign(check,{status:'passed',verified:true,source:'owner-attestation',evidence:evidence.trim()});
      if(run.acceptance.integrity?.status!=='failed'&&run.acceptance.checks.length===objective.acceptanceCriteria.length&&run.acceptance.checks.every(c=>c.status==='passed'&&c.verified)){
        run.acceptance.status='passed';run.acceptance.verified=true;
        const reviewed=!run.configSnapshot.sequence.some(s=>s.type==='R')||run.stages.some(s=>s.type==='R'&&s.status==='completed'&&!s.result?.unresolvedIssues?.length);
        if(reviewed&&run.stages.some(s=>s.type==='E'&&s.status==='completed')){run.status='completed';objective.status='verified';objective.implementationStatus='implemented';objective.verificationStatus='passed';run.reason='Executable checks passed and declared manual criteria were attested by the owner.';}
      }
      run.version++;this.event(state,'acceptance-attested',{runId,objectiveId:objective.id,criterionId,requestId,source:'owner'});state.operations[key]={fingerprint,result:structuredClone(run)};return structuredClone(run);
    });
    if(result.status==='completed')this.scheduleIntegration(result.id);return result;
  }
  async gitControl({runId,action,expectedVersion,requestId}) {
    if(!/^[\w-]{8,100}$/.test(requestId??''))fail(400,'Supply a stable Git-control request ID.');
    const key='git_'+requestId,fingerprint=JSON.stringify([runId,action]);let replay=false;
    const run=await this.transaction(state=>{
      const prior=Object.hasOwn(state.operations,key)?state.operations[key]:null;if(prior){if(prior.fingerprint!==fingerprint)fail(409,'This Git-control request belongs to another action.');replay=true;return structuredClone(prior.result);}
      if(state.version!==expectedVersion)fail(409,'Development changed. Refresh before changing Git state.');
      const r=state.runs.find(r=>r.id===runId);
      if(!r?.workspace||live(r)||this.active.has(runId)||alive(r.childPid,r.childIdentity)||r.gitOperation?.status==='running')fail(409,'Stop the run before reconciliation or rollback.');
      r.gitOperation={requestId,action,status:'running',startedAt:iso(),ownerPid:process.pid,ownerIdentity:identity(process.pid)};state.operations[key]={fingerprint,result:{...structuredClone(r),reason:'Git operation checkpointed; inspect current state if its result is interrupted.'}};this.event(state,'git-operation-started',{runId,action,requestId});return structuredClone(r);
    });
    if(replay)return run;
    const objective=this.read().objectives.find(o=>o.id===run.objectiveId);
    const complete=async result=>{await this.transaction(state=>{const r=state.runs.find(r=>r.id===runId);r.gitOperation.status='finished';state.operations[key]={fingerprint,result:structuredClone(result)};});return result;};
    let candidate=null,candidateBranch=null;
    try {
    if(await git(run.workspace,'branch','--show-current')!==run.branch)fail(409,'The isolated branch changed.');
    if(action==='rollback'){
      const rescue=await this.checkpoint(run,'Preserve work before requested rollback');
      const rescueBranch='orchestration-rescue/'+randomUUID();await git(run.workspace,'branch',rescueBranch,rescue);
      await git(run.workspace,'reset','--hard',run.baseCommit);
      return complete(await this.updateRun(runId,r=>{r.status='paused';r.stageIndex=0;r.cycle=1;r.acceptance={status:'pending',verified:false,checks:[]};r.rollback={at:iso(),target:run.baseCommit,rescueBranch,rescueCommit:rescue};r.reason='Isolated changes rolled back; the rescue branch preserves previous work.';},'run-rolled-back'));
    }
    if(run.status!=='completed'||run.acceptance.status!=='passed')fail(409,'Verify the objective before reconciliation.');
    if(await git(run.workspace,'status','--porcelain=v1','--untracked-files=all'))fail(409,'The verified workspace has uncommitted changes. Checkpoint and verify them before reconciliation.');
    if(!isApprovalCurrent(objective)||run.approvalPlanVersion!==objective.planVersion)fail(403,'The objective changed after verification. Reapprove and verify its current scope.');
    if(await git(run.sourceRepo,'status','--porcelain=v1','--untracked-files=all'))fail(409,'The source checkout has uncommitted work. It was left unchanged.');
    if(run.sourceBranch!==undefined&&await git(run.sourceRepo,'branch','--show-current')!==run.sourceBranch)fail(409,'The source branch changed after this run started.');
    const sourceHead=await git(run.sourceRepo,'rev-parse','HEAD');candidate=join(this.env.DATA_DIR,'orchestration-reconciliation',randomUUID());candidateBranch='orchestration-reconcile/'+randomUUID();
    await mkdir(join(this.env.DATA_DIR,'orchestration-reconciliation'),{recursive:true,mode:0o700});
    await git(run.sourceRepo,'worktree','add','-b',candidateBranch,candidate,sourceHead);
      await git(candidate,'-c','user.name=Desktop Orchestration','-c','user.email=desktop@localhost','merge','--no-edit',run.branch);
      const acceptance=await this.verify(objective,candidate,new AbortController().signal,run.manualEvidence);
      if(acceptance.status!=='passed')fail(409,'The integrated candidate failed acceptance. Source was left unchanged.');
      if(await git(candidate,'status','--porcelain=v1','--untracked-files=all'))fail(409,'Acceptance changed the integrated candidate. Source was left unchanged.');
      if(await git(run.sourceRepo,'rev-parse','HEAD')!==sourceHead||await git(run.sourceRepo,'status','--porcelain=v1','--untracked-files=all'))fail(409,'Source changed during reconciliation. It was left unchanged.');
      if(run.sourceBranch!==undefined&&await git(run.sourceRepo,'branch','--show-current')!==run.sourceBranch)fail(409,'The source branch changed during reconciliation. It was left unchanged.');
      const currentObjective=this.read().objectives.find(o=>o.id===objective.id);if(!isApprovalCurrent(currentObjective)||currentObjective.planVersion!==run.approvalPlanVersion)fail(409,'Objective approval changed during reconciliation. Source was preserved.');
      await git(run.sourceRepo,'merge','--ff-only',candidateBranch);
      const integratedCommit=await git(run.sourceRepo,'rev-parse','HEAD');
      return complete(await this.updateRun(runId,(r,s)=>{r.reconciliation={status:'integrated',commit:integratedCommit,branch:candidateBranch,at:iso(),acceptance};s.objectives.find(o=>o.id===r.objectiveId).implementationStatus='integrated';r.reason='Verified candidate reconciled into the source checkout. No deployment was performed.';},'run-reconciled'));
    }catch(e){const failed=await this.updateRun(runId,r=>{r.reconciliation={status:'blocked',candidate,candidateBranch,reason:e.message};r.reason=action==='rollback'?'Rollback requires attention; source was preserved.':'Reconciliation requires attention; source was preserved.';},action+'-blocked');await complete(failed);throw e;}
  }
  history(id){const state=this.read(),run=state.runs.find(r=>r.id===id);if(!run)fail(404,'Run not found.');return{run,events:state.events.filter(e=>e.runId===id)};}
  async close(){this.closed=true;for(const timer of this.releaseTimers.values())clearTimeout(timer);this.releaseTimers.clear();for(const controller of this.active.values())controller.abort();await Promise.allSettled([...this.releaseWork]);await this.chain;}
}
