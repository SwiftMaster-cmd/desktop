import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DevelopmentEngine } from '../local-host/development-engine.mjs';
import { createTogetherHandoffs } from '../local-host/together-handoff.mjs';
import { promoteRoom } from '../local-host/together-promote.mjs';

const exec=promisify(execFile),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const plan='## Goal\nA small isolated change.\n## Context found\nREADME.md contains the baseline.\n## Decisions\nPreserve the source checkout.\n## Tasks\n- [ ] T1: Update README.md. Verify: owner confirms the change.\n';
const decision=(choice='codex')=>({choice,options:[{provider:choice??'codex',allowed:!!choice,headroom:choice?60:null,reasons:choice?[]:['allowance is unknown']},{provider:choice==='codex'?'claude':'codex',allowed:!!choice,headroom:20,reasons:[]}]});
async function fixture(t,{launch=false,preflight,now}={}){
  const root=await mkdtemp(join(tmpdir(),'together-queue-')),repo=join(root,'source'),planDir=join(root,'plan');
  await exec('git',['init','-b','main',repo]);await writeFile(join(repo,'README.md'),'Baseline\n');
  await exec('git',['-C',repo,'add','.']);await exec('git',['-C',repo,'-c','user.name=Test','-c','user.email=test@localhost','commit','-m','baseline']);
  await mkdir(planDir);await writeFile(join(planDir,'PLAN.md'),plan);
  let verdict=decision(),activities=[];const calls=[],starts=[];
  const engine=new DevelopmentEngine({DATA_DIR:join(root,'private')},{providers:{async run({context,workspace}){
    calls.push(context);if(context.stage.type==='E')await writeFile(join(workspace,'README.md'),'Implemented in isolation\n');
    return {result:{workPerformed:'Fixture stage.',discoveries:[],decisions:[],changes:context.stage.type==='E'?['README.md']:[],tests:[],unresolvedIssues:[],resources:{measured:null,estimated:null},recommendedNextAction:'continue'},measured:null};
  }}});
  if(!launch)engine.launch=id=>starts.push(id);
  const room={id:'3f0c2a52-1111-4222-8333-444455556666',title:'Together fixture',planDir,rounds:[]};
  const options={engine,repoPath:repo,allocator:{decide:async()=>verdict},activity:()=>activities,intervalMs:3600000,...(preflight?{preflight}:{}),...(now?{now}:{})};
  const queue=createTogetherHandoffs(options);
  t.after(async()=>{queue.close();await engine.close();for(let n=0;n<500&&engine.active.size;n++)await sleep(10);engine.db.close();engine.coordination.close();await rm(root,{recursive:true,force:true});});
  return {engine,queue,room,repo,planDir,options,calls,starts,setDecision:d=>{verdict=d;},setActivity:a=>{activities=a;},enqueue:requestId=>queue.enqueue({room,requestId:requestId??'handoff-request-1'})};
}

test('discussion and proposal do not execute; explicit handoff chooses Codex with more reported room and binds bounded approval',async t=>{
  const f=await fixture(t);assert.equal(f.starts.length,0);
  await promoteRoom({room:f.room,engine:f.engine,repoPath:f.repo});await f.queue.tick();assert.equal(f.starts.length,0);
  const sent=await f.enqueue();assert.equal(sent.handoffs.length,1);assert.equal(sent.handoffs[0].agent,'codex');assert.ok(sent.handoffs[0].runId);
  const state=f.engine.read(),o=state.objectives[0],run=state.runs[0];
  assert.equal(o.approval.approvedBy,'owner');assert.ok(o.currentCapabilities.some(x=>x.includes('Preserve the source')));
  assert.ok(run.configSnapshot.sequence.every(s=>s.agent==='codex'));assert.ok(run.configSnapshot.sequence.some(s=>s.type==='E'));assert.ok(run.configSnapshot.sequence.some(s=>s.type==='R'));
  assert.equal(run.configSnapshot.maxParallelObjectives,1);assert.ok(run.configSnapshot.maxStages<=12);assert.ok(run.configSnapshot.maxDurationMs<=3600000);
  assert.equal(state.handoffs[0].authorization.noDeployment,true);assert.equal(f.starts.length,1);
  await f.enqueue();await f.enqueue('another-request-1');await f.queue.tick();assert.equal(f.starts.length,1);assert.equal(f.engine.read().runs.length,1);
});

test('selected Codex waits for its other chat, then starts automatically when idle',async t=>{
  const f=await fixture(t),task=f.engine.coordination.start({provider:'codex',cwd:f.repo,mode:'read-only',title:'An independent chat'});
  let sent=await f.enqueue();assert.equal(sent.handoffs[0].status,'queued');assert.equal(sent.handoffs[0].agent,'codex');assert.match(sent.handoffs[0].reason,/current work/);assert.equal(f.starts.length,0);
  f.engine.coordination.finish(task.id,'completed');await f.queue.tick();assert.equal(f.starts.length,1);assert.equal(f.queue.list(f.room.id)[0].agent,'codex');
});

test('Claude is selected when resource policy gives it more room; live Together research also holds the worker',async t=>{
  const f=await fixture(t);f.setDecision(decision('claude'));f.setActivity(['claude']);
  const sent=await f.enqueue();assert.equal(sent.handoffs[0].agent,'claude');assert.equal(f.starts.length,0);
  f.setActivity([]);await f.queue.tick();assert.equal(f.engine.read().runs[0].configSnapshot.sequence[0].agent,'claude');
});

test('unknown allowances and dirty source remain queued without fabricating usage or editing the source',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));let sent=await f.enqueue();assert.match(sent.handoffs[0].reason,/unknown/);assert.equal(f.starts.length,0);assert.equal(f.engine.read().objectives[0].approval,null);
  f.setDecision(decision());await writeFile(join(f.repo,'README.md'),'Other assistant in progress\n');await f.queue.tick();
  assert.match(f.queue.list(f.room.id)[0].reason,/source checkout to be clean/);assert.equal(f.starts.length,0);assert.equal(await readFile(join(f.repo,'README.md'),'utf8'),'Other assistant in progress\n');
  await writeFile(join(f.repo,'README.md'),'Baseline\n');await f.queue.tick();assert.equal(f.starts.length,1);
});

test('queued handoffs survive queue recreation, and pause/cancel never auto resume',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));const item=(await f.enqueue()).handoffs[0];f.queue.close();
  const restored=createTogetherHandoffs(f.options);t.after(()=>restored.close());assert.equal(restored.list(f.room.id)[0].id,item.id);
  const c=(action,requestId)=>restored.control({roomId:f.room.id,id:item.id,action,requestId});
  await c('pause','control-pause-1');f.setDecision(decision());await restored.tick();assert.equal(f.starts.length,0);assert.equal(restored.list(f.room.id)[0].status,'paused');
  await c('resume','control-resume-1');await c('cancel','control-cancel-1');await restored.tick();assert.equal(f.starts.length,0);assert.equal(restored.list(f.room.id)[0].status,'cancelled');
  await c('cancel','control-cancel-1');await assert.rejects(c('pause','control-cancel-1'),/another action/);
  await assert.rejects(restored.control({roomId:'another-room',id:item.id,action:'cancel',requestId:'other-control-1'}),/not found/);
});

test('post-handoff scope edits block automatic approval, and research-only rounds cannot hand off',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));const item=(await f.enqueue()).handoffs[0];
  await f.engine.command({action:'updateObjective',id:item.objectiveId,changes:{description:'Changed after authorization'},expectedVersion:f.engine.read().version,requestId:'owner-scope-edit-1'});
  f.setDecision(decision());await f.queue.tick();assert.equal(f.starts.length,0);assert.equal(f.queue.list(f.room.id)[0].status,'blocked');
  await assert.rejects(f.queue.enqueue({room:{...f.room,rounds:[{status:'running'}]},requestId:'handoff-request-2'}),/planning to finish/);
});

test('separate objectives wait for the approved development slot instead of oversubscribing',async t=>{
  const f=await fixture(t);await writeFile(join(f.planDir,'PLAN.md'),plan+'- [ ] T2: Inspect the result separately. Verify: owner confirms.\n');
  const sent=await f.enqueue();assert.equal(sent.handoffs.length,2);assert.equal(f.starts.length,1);assert.match(sent.handoffs[1].reason,/slot is busy/);
  await f.queue.tick();assert.equal(f.starts.length,1);
});

test('handoff runs real temporary Git stages and shows pending acceptance without claiming completion',async t=>{
  const f=await fixture(t,{launch:true});const sent=await f.enqueue();const runId=sent.handoffs[0].runId;
  for(let n=0;n<700&&f.engine.active.size;n++)await sleep(10);
  assert.equal(f.engine.active.size,0);const run=f.engine.read().runs.find(r=>r.id===runId);
  assert.deepEqual(f.calls.map(c=>c.stage.type),['P','E','R']);assert.equal(run.status,'paused');assert.equal(f.queue.list(f.room.id)[0].status,'awaiting-verification');
  assert.equal(await readFile(join(f.repo,'README.md'),'utf8'),'Baseline\n');assert.equal(await readFile(join(run.workspace,'README.md'),'utf8'),'Implemented in isolation\n');
  assert.equal(run.consumption.unknownTokenStages,3);assert.equal(run.acceptance.verified,false);
});

test('typed acceptance completes the automatic handoff against a real Git checkpoint without integrating the source',async t=>{
  const f=await fixture(t,{launch:true});await writeFile(join(f.planDir,'PLAN.md'),plan.replace('owner confirms the change.','file README.md'));
  const sent=await f.enqueue();const runId=sent.handoffs[0].runId;
  for(let n=0;n<700&&f.engine.active.size;n++)await sleep(10);
  const run=f.engine.read().runs.find(r=>r.id===runId);
  assert.deepEqual(f.calls.map(c=>c.stage.type),['P','E','R']);assert.equal(run.status,'completed');assert.equal(f.queue.list(f.room.id)[0].status,'completed');
  assert.equal(run.acceptance.status,'passed');assert.equal(run.acceptance.verified,true);assert.equal(run.acceptance.integrity.status,'passed');
  assert.equal(await readFile(join(f.repo,'README.md'),'utf8'),'Baseline\n');assert.equal(await readFile(join(run.workspace,'README.md'),'utf8'),'Implemented in isolation\n');
  assert.equal(f.engine.read().objectives[0].implementationStatus,'implemented');
});

test('queued cancellation and its retry receipt roll back together if their commit is interrupted',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));const item=(await f.enqueue()).handoffs[0];
  const input={roomId:f.room.id,id:item.id,action:'cancel',requestId:'atomic-cancel-request-1'};
  const key='handoff_control_'+input.requestId,transaction=f.engine.transaction.bind(f.engine);
  f.engine.transaction=fn=>transaction(async state=>{
    const result=await fn(state);
    if(state.operations[key])throw new Error('Simulated interruption before the control commit.');
    return result;
  });
  await assert.rejects(f.queue.control(input),/Simulated interruption/);
  f.engine.transaction=transaction;
  assert.equal(f.queue.list(f.room.id)[0].status,'queued','an uncommitted receipt cannot leave cancellation committed separately');
  assert.equal(f.engine.read().operations[key],undefined);
  const cancelled=await f.queue.control(input);assert.equal(cancelled.handoffs[0].status,'cancelled');
  const version=f.engine.read().version;
  const replay=await f.queue.control(input);assert.equal(replay.handoffs[0].status,'cancelled');assert.equal(f.engine.read().version,version);
  f.setDecision(decision());await f.queue.tick();assert.equal(f.starts.length,0);
});

test('closing the queue during an asynchronous checkout check leaves captured work queued without launching',async t=>{
  let entered,release;
  const checking=new Promise(resolve=>{entered=resolve;}),released=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,{preflight:async()=>{entered();await released;return {ready:true};}});
  const sending=f.enqueue();await checking;f.queue.close();release();
  const sent=await sending;
  assert.equal(f.starts.length,0);assert.equal(f.engine.read().runs.length,0);
  assert.equal(f.engine.read().objectives[0].approval,null,'closed dispatch cannot approve the queued objective');
  assert.equal(sent.handoffs[0].status,'queued');
  assert.equal(f.engine.read().handoffs.length,1,'the authorized handoff remains available for later recovery');
});

test('sending an unchanged plan again never approves an edited objective under its old source identity',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));const original=(await f.enqueue()).handoffs[0];
  await f.engine.command({action:'updateObjective',id:original.objectiveId,changes:{description:'Substituted work that is absent from the plan.',requiredChanges:['An additional unplanned change.']},expectedVersion:f.engine.read().version,requestId:'edit-imported-objective-1'});
  f.setDecision(decision());const sent=await f.enqueue('resend-plan-request-1');
  const state=f.engine.read(),edited=state.objectives.find(o=>o.id===original.objectiveId),fresh=state.objectives.find(o=>o.id!==original.objectiveId);
  assert.equal(edited.description,'Substituted work that is absent from the plan.');assert.equal(edited.approval,null,'a click on the plan cannot approve unrelated edits');
  assert.ok(fresh);assert.equal(fresh.sourceProposalId,edited.sourceProposalId,'provenance alone cannot make content immutable');
  assert.equal(fresh.description,'Update README.md.');assert.deepEqual(fresh.requiredChanges,[]);assert.equal(fresh.approval.approvedBy,'owner');
  assert.equal(f.starts.length,1);assert.equal(state.runs.length,1);assert.equal(state.runs[0].objectiveId,fresh.id);
  assert.equal(sent.handoffs.find(h=>h.objectiveId===edited.id).status,'blocked');
});

test('queue recovery attaches a committed run by stable request when the handoff link was not saved',async t=>{
  const f=await fixture(t),sent=await f.enqueue(),item=sent.handoffs[0],run=f.engine.read().runs[0];
  assert.equal(run.requestId,'together-run-'+item.id);assert.equal(f.starts.length,1);
  await f.engine.transaction(state=>{delete state.handoffs.find(h=>h.id===item.id).runId;f.engine.event(state,'review-interrupted-link',{handoffId:item.id});});
  f.queue.close();const restored=createTogetherHandoffs(f.options);t.after(()=>restored.close());
  await restored.tick();
  assert.equal(f.engine.read().handoffs.find(h=>h.id===item.id).runId,run.id);
  assert.equal(restored.list(f.room.id)[0].runId,run.id);assert.equal(f.engine.read().runs.length,1);assert.equal(f.starts.length,1,'recovery cannot launch a duplicate participant');
});

test('an explicit worker request restricts policy selection and every execution stage',async t=>{
  const f=await fixture(t),decisions=[];
  f.options.allocator.decide=async input=>{decisions.push(input);return decision('claude');};
  const result=await f.queue.enqueue({room:f.room,requestId:'requested-claude-1',requestedAgent:'claude'});
  assert.deepEqual(decisions,[{kind:'development',providers:['claude']}]);
  assert.equal(result.handoffs[0].agent,'claude');assert.equal(result.handoffs[0].requestedAgent,'claude');
  assert.match(result.handoffs[0].assignmentReason,/requested by the owner/);
  const state=f.engine.read();assert.deepEqual(state.handoffs[0].authorization.providers,['claude']);
  assert.ok(state.runs[0].configSnapshot.sequence.every(s=>s.agent==='claude'));
  assert.equal(state.operations['together_handoff_requested-claude-1'].requestedAgent,'claude');
});

test('requested worker waits without falling back when another provider is allowed, including after recovery',async t=>{
  const f=await fixture(t),decisions=[];
  f.options.allocator.decide=async input=>{decisions.push(input);return {choice:'codex',options:[{provider:'codex',allowed:true,headroom:90,reasons:[]},{provider:'claude',allowed:false,headroom:null,reasons:['Claude allowance unavailable']}]};};
  let result=await f.queue.enqueue({room:f.room,requestId:'requested-wait-1',requestedAgent:'claude'});
  assert.equal(result.handoffs[0].agent,'claude');assert.equal(result.handoffs[0].status,'queued');
  assert.match(result.handoffs[0].reason,/Claude allowance unavailable/);assert.equal(f.starts.length,0);
  assert.deepEqual(result.handoffs[0].resourceDecision.options.map(o=>o.provider),['claude']);
  f.queue.close();const restored=createTogetherHandoffs(f.options);t.after(()=>restored.close());await restored.tick();
  assert.equal(restored.list(f.room.id)[0].requestedAgent,'claude');assert.equal(f.starts.length,0);
  assert.ok(decisions.every(d=>JSON.stringify(d.providers)==='["claude"]'));
});

test('handoff idempotence binds worker selection and conflicting new requests do not reassign existing work',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));
  const input={room:f.room,requestId:'requested-binding-1',requestedAgent:'codex'};
  const result=await f.queue.enqueue(input),id=result.handoffs[0].id,version=f.engine.read().version;
  assert.equal((await f.queue.enqueue(input)).handoffs[0].id,id);
  await assert.rejects(f.queue.enqueue({...input,requestedAgent:'claude'}),e=>e.status===409);
  await assert.rejects(f.queue.enqueue({...input,requestedAgent:null}),e=>e.status===409);
  await assert.rejects(f.queue.enqueue({...input,requestId:'requested-binding-2',requestedAgent:'claude'}),e=>e.status===409);
  assert.equal(f.engine.read().version,version);assert.equal(f.engine.read().handoffs.length,1);
  assert.equal(f.engine.read().operations['together_handoff_requested-binding-2'],undefined);
  await f.queue.control({roomId:f.room.id,id,action:'cancel',requestId:'requested-cancel-1'});
  const next=await f.queue.enqueue({...input,requestId:'requested-binding-3',requestedAgent:'claude'});
  assert.equal(next.handoffs.length,2);assert.equal(next.handoffs[0].status,'cancelled');
  assert.equal(next.handoffs[1].requestedAgent,'claude');assert.equal(next.handoffs[1].status,'queued');assert.equal(f.starts.length,0);
});

test('automatic legacy receipts retain automatic binding, and invalid workers never promote objectives',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));
  await assert.rejects(f.queue.enqueue({room:f.room,requestId:'invalid-worker-1',requestedAgent:'other'}),e=>e.status===400);
  assert.equal(f.engine.read().objectives.length,0);
  const first=await f.enqueue();await f.engine.transaction(state=>{delete state.operations['together_handoff_handoff-request-1'].requestedAgent;});
  assert.equal((await f.enqueue()).handoffs[0].id,first.handoffs[0].id);
  await assert.rejects(f.queue.enqueue({room:f.room,requestId:'handoff-request-1',requestedAgent:'codex'}),e=>e.status===409);
});

test('queue reports quota, provider activity and dirty source blockers together with a resource estimate and real retry time',async t=>{
  const at='2026-12-02T23:00:00.000Z',readyAt='2026-12-03T01:00:00.000Z';
  const f=await fixture(t,{now:()=>at});f.setActivity(['codex']);
  f.setDecision({choice:null,readyAt,options:[{provider:'codex',allowed:false,reasons:['ahead of the weekly pace'],readyAt},{provider:'claude',allowed:false,reasons:['Claude limit reached'],readyAt:null}]});
  await writeFile(join(f.repo,'README.md'),'Work in progress\n');
  const item=(await f.enqueue()).handoffs[0],codes=item.blockers.map(b=>b.code);
  assert.deepEqual(codes,['resources-codex','resources-claude','busy-codex','source-dirty']);
  assert.match(item.blockers.find(b=>b.code==='source-dirty').detail,/1 changed or untracked paths/);
  assert.match(item.blockers.find(b=>b.code==='source-dirty').action,/Commit or stash/);
  assert.equal(item.checkedAt,at);assert.equal(item.readyAt,readyAt);
  assert.deepEqual(item.retry,{automatic:true,intervalMs:3600000,nextCheckAt:'2026-12-03T00:00:00.000Z'});
  assert.equal(item.canCheckNow,true);assert.equal(item.executionStarted,false);assert.equal(item.runId,null);
  assert.equal(f.starts.length,0);assert.equal(f.engine.read().objectives[0].approval,null);
});

test('Check now dispatches only the chosen room, validates scope and never duplicates a run',async t=>{
  let at='2026-12-02T23:00:00.000Z';const f=await fixture(t,{now:()=>at});f.setDecision(decision(null));
  const first=(await f.enqueue()).handoffs[0];
  const otherRoom={...f.room,id:'4f0c2a52-1111-4222-8333-444455556666',title:'Another room'};
  const second=(await f.queue.enqueue({room:otherRoom,requestId:'scoped-room-two-1'})).handoffs[0];
  const version=f.engine.read().version;
  await assert.rejects(f.queue.check({roomId:'invalid/room'}),e=>e.status===400);
  await assert.rejects(f.queue.check({roomId:f.room.id,id:second.id}),e=>e.status===404);
  assert.equal(f.engine.read().version,version);
  at='2026-12-02T23:01:00.000Z';f.setDecision(decision());
  const result=await f.queue.check({roomId:otherRoom.id});
  assert.equal(result.checkedAt,at);assert.equal(result.handoffs.length,1);assert.ok(result.handoffs[0].runId);
  assert.equal(result.handoffs[0].canCheckNow,false);assert.equal(f.starts.length,1);
  assert.equal(f.queue.list(f.room.id)[0].checkedAt,first.checkedAt,'an unrelated room is not rechecked');
  assert.equal(f.queue.list(f.room.id)[0].runId,null);
  await f.queue.check({roomId:otherRoom.id,id:second.id});assert.equal(f.starts.length,1);assert.equal(f.engine.read().runs.length,1);
});

test('Check now can target one queued task without checking or starting another task in the same room',async t=>{
  let at='2026-12-02T23:00:00.000Z';const f=await fixture(t,{now:()=>at});f.setDecision(decision(null));
  await writeFile(join(f.planDir,'PLAN.md'),plan+'- [ ] T2: Inspect separately. Verify: owner confirms.\n');
  const [first,second]=(await f.enqueue()).handoffs;
  at='2026-12-02T23:05:00.000Z';f.setDecision(decision());
  const result=await f.queue.check({roomId:f.room.id,id:second.id});
  assert.equal(result.handoffs.find(h=>h.id===first.id).checkedAt,first.checkedAt);
  assert.equal(result.handoffs.find(h=>h.id===first.id).runId,null);
  assert.equal(result.handoffs.find(h=>h.id===second.id).checkedAt,at);
  assert.ok(result.handoffs.find(h=>h.id===second.id).runId);assert.equal(f.starts.length,1);
});

test('paused, cancelled and scope-changed handoffs cannot be resumed or reauthorized by Check now',async t=>{
  let at='2026-12-02T23:00:00.000Z';const f=await fixture(t,{now:()=>at});f.setDecision(decision(null));
  const item=(await f.enqueue()).handoffs[0];
  await f.queue.control({roomId:f.room.id,id:item.id,action:'pause',requestId:'check-pause-1'});
  at='2026-12-02T23:05:00.000Z';f.setDecision(decision());
  let checked=(await f.queue.check({roomId:f.room.id,id:item.id})).handoffs[0];
  assert.equal(checked.status,'paused');assert.equal(checked.canCheckNow,false);assert.equal(checked.retry.automatic,false);assert.equal(checked.blockers[0].code,'paused');assert.equal(checked.checkedAt,item.checkedAt);assert.equal(f.starts.length,0);
  await f.queue.control({roomId:f.room.id,id:item.id,action:'cancel',requestId:'check-cancel-1'});
  checked=(await f.queue.check({roomId:f.room.id,id:item.id})).handoffs[0];assert.equal(checked.status,'cancelled');assert.equal(checked.retry.automatic,false);assert.equal(f.starts.length,0);
  const other=await fixture(t);other.setDecision(decision(null));const blocked=(await other.enqueue()).handoffs[0];
  await other.engine.command({action:'updateObjective',id:blocked.objectiveId,changes:{description:'Owner changed the scope'},expectedVersion:other.engine.read().version,requestId:'check-scope-update-1'});
  other.setDecision(decision());checked=(await other.queue.check({roomId:other.room.id,id:blocked.id})).handoffs[0];
  assert.equal(checked.status,'blocked');assert.equal(checked.blockers[0].code,'scope-changed');assert.equal(checked.retry.automatic,false);assert.equal(checked.canCheckNow,false);assert.equal(other.starts.length,0);assert.equal(other.engine.read().objectives[0].approval,null);
});

test('unavailable resource, activity and checkout observations fail safe while exposing each blocker',async t=>{
  const f=await fixture(t,{preflight:async()=>{throw Error('Checkout unavailable');}});
  f.options.allocator.decide=async()=>{throw Error('Allocator unavailable');};
  f.engine.coordination.list=()=>{throw Error('Activity unavailable');};
  const item=(await f.enqueue()).handoffs[0];
  assert.deepEqual(item.blockers.map(b=>b.code),['resources-unavailable','availability-codex','availability-claude','source-unavailable']);
  assert.equal(item.status,'queued');assert.equal(item.readyAt,null);assert.equal(item.canCheckNow,true);assert.equal(f.starts.length,0);assert.equal(f.engine.read().objectives[0].approval,null);
});

test('allowance-paused existing runs expose their separate automatic retry without offering a misleading Check now',async t=>{
  const f=await fixture(t),item=(await f.enqueue()).handoffs[0],runId=item.runId;
  await f.engine.transaction(state=>{const run=state.runs.find(r=>r.id===runId);run.status='paused';run.reason='Waiting for updated quota';run.resourceWait={agent:'codex',kind:'development',since:'2026-12-02T23:00:00.000Z',readyAt:'2026-12-03T01:00:00.000Z'};});
  const checked=(await f.queue.check({roomId:f.room.id,id:item.id})).handoffs[0];
  assert.equal(checked.status,'queued');assert.equal(checked.canCheckNow,false);assert.equal(checked.retry.automatic,true);assert.equal(checked.retry.intervalMs,60000);assert.equal(checked.readyAt,'2026-12-03T01:00:00.000Z');assert.equal(checked.blockers[0].code,'run-resources');assert.equal(f.starts.length,1);
  assert.equal(f.engine.read().runs[0].status,'paused');
});

test('moving retry estimates persist without appending duplicate unchanged-blocker events',async t=>{
  let at='2026-12-02T23:00:00.000Z';const f=await fixture(t,{now:()=>at});
  f.options.allocator.decide=async()=>{
    const readyAt=new Date(Date.parse(at)+120000).toISOString();
    return {choice:null,readyAt,options:['codex','claude'].map(provider=>({provider,allowed:false,reasons:['waiting for fresh quota evidence'],readyAt}))};
  };
  const item=(await f.enqueue()).handoffs[0],before=f.engine.read();
  at='2026-12-02T23:00:10.000Z';
  const checked=(await f.queue.check({roomId:f.room.id,id:item.id})).handoffs[0],after=f.engine.read();
  assert.equal(checked.checkedAt,at);assert.equal(checked.readyAt,'2026-12-02T23:02:10.000Z');
  assert.equal(checked.resourceDecision.options[0].readyAt,checked.readyAt);
  assert.equal(after.events.length,before.events.length);assert.equal(after.version,before.version);
  assert.equal(after.handoffs[0].updatedAt,before.handoffs[0].updatedAt);
});

test('legacy blocked handoffs identify changed scope from current state without a new check or authorization',async t=>{
  const f=await fixture(t);f.setDecision(decision(null));const item=(await f.enqueue()).handoffs[0];
  await f.engine.command({action:'updateObjective',id:item.objectiveId,changes:{description:'Revised after the original capture'},expectedVersion:f.engine.read().version,requestId:'legacy-scope-change-1'});
  await f.engine.transaction(state=>{const old=state.handoffs.find(h=>h.id===item.id);old.status='blocked';old.reason='The captured objective needs review';delete old.blockers;delete old.checkedAt;});
  const before=f.engine.read(),shown=f.queue.list(f.room.id)[0];
  assert.equal(shown.blockers[0].code,'scope-changed');assert.equal(shown.blockers[0].label,'Plan changed after handoff');
  assert.equal(shown.retry.automatic,false);assert.equal(shown.canCheckNow,false);assert.equal(shown.checkedAt,null);
  assert.equal(f.engine.read().version,before.version);assert.equal(f.starts.length,0);assert.equal(f.engine.read().objectives[0].approval,null);
});

test('a waiting task can be sent to the back of the queue, once per request, and keeps its status',async t=>{
  let clock=1;const f=await fixture(t,{now:()=>new Date(1700000000000+(clock++)*1000).toISOString()});f.setDecision(decision(null));
  const item=(await f.enqueue()).handoffs[0];
  const back=await f.queue.control({roomId:f.room.id,id:item.id,action:'back',requestId:'back-request-1'});
  assert.equal(back.handoffs[0].status,'queued');assert.ok(back.handoffs[0].createdAt>item.createdAt);
  const version=f.engine.read().version;await f.queue.control({roomId:f.room.id,id:item.id,action:'back',requestId:'back-request-1'});assert.equal(f.engine.read().version,version);
});
