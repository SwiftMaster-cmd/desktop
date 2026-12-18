// Owner-authorized Together plans wait durably for allowance, an idle participant and a safe checkout.
// Discussion never enqueues work. The handoff action authorizes only the captured objectives and bounds.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { promoteRoom } from './together-promote.mjs';
import { resources } from './resources.mjs';
import { mutateOrchestration, isApprovalCurrent } from '../src/development-orchestration.mjs';
import { recommendStrategy } from '../src/development-strategy.mjs';
import { developmentLoop } from './development-loop.mjs';

const exec = promisify(execFile);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const REQUEST = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const live = run => ['queued', 'running'].includes(run.status);
// Include every objective field except runtime evidence/configuration, which the scheduler captures separately.
const scope = o => JSON.stringify(Object.fromEntries(Object.keys(o).sort().filter(k => !['config','planVersion','approval','status','implementationStatus','verificationStatus','updatedAt'].includes(k)).map(k => [k, o[k]])));
const runRequest = id => 'together-run-' + id;
const name = agent => agent === 'codex' ? 'Codex' : agent === 'claude' ? 'Claude' : 'An agent';
const timestamp = value => typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;
// Retry estimates move with each observation; retain them without turning idle polls into events.
const diagnosticIdentity=value=>JSON.stringify(value,(key,entry)=>key==='readyAt'?undefined:entry);

export async function checkoutReady(repoPath) {
  try {
    const { stdout } = await exec('git', ['-C', repoPath, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding:'utf8', timeout:15000, maxBuffer:2_000_000 });
    const changedPaths=stdout.split('\n').filter(Boolean).length;
    return changedPaths ? { ready:false, code:'source-dirty', changedPaths, reason:`Waiting for the source checkout to be clean; ${changedPaths} changed or untracked paths. Existing work is preserved.` } : { ready:true };
  } catch { return { ready:false, code:'source-unavailable', reason:'Waiting for an accessible Git repository on this laptop.' }; }
}

export function createTogetherHandoffs({ engine, repoPath, allocator = resources, activity = () => [], preflight = checkoutReady, intervalMs = 10000, now = () => new Date().toISOString(), log = () => {} }) {
  let closed = false, chain = Promise.resolve();
  let nextAutomaticCheckAt=new Date(Date.parse(now())+intervalMs).toISOString();
  const serial = fn => { const work = chain.then(fn); chain = work.catch(() => {}); return work; };
  const entries = state => state.handoffs ?? [];
  const findRun = (state, item) => state.runs.find(r => r.id === item.runId || r.requestId === runRequest(item.id));
  function presented(state, item) {
    const run = findRun(state, item);
    let status = item.status, reason = item.reason;
    if (run) {
      status = run.status;
      if (status === 'paused' && run.acceptance?.status === 'manual-required') status = 'awaiting-verification';
      if (status === 'paused' && run.resourceWait) status = 'queued';
      if (status === 'exhausted' || status === 'interrupted') status = 'paused';
      reason = run.reason;
    }
    const automatic=!closed&&(run?run.status==='paused'&&!!run.resourceWait:item.status==='queued');
    const retryInterval=run?.resourceWait?60000:intervalMs,checkedAt=timestamp(item.checkedAt),readyAt=timestamp(run?.resourceWait?.readyAt??item.readyAt);
    const retry={automatic,intervalMs:retryInterval,...(automatic&&!run?{nextCheckAt:nextAutomaticCheckAt}:{})};
    let blockers=run?[]:item.blockers??[];
    const spent=/allocation is exhausted/i.test(reason||''),unmet=(run?.acceptance?.checks||[]).filter(c=>c.status!=='passed').length,stages=run?.stages?.length||0;
    const facts=run?`${stages} stage${stages===1?'':'s'} ran · ${unmet} check${unmet===1?'':'s'} unmet · ${run.push?.status==='pushed'?'pushed to origin':run.reconciliation?.status==='integrated'?'integrated into source':'not merged or pushed'}`:'';
    if(status==='paused')blockers=[{code:spent?'budget':'paused',label:spent?'Stage budget used up':/No valid structured stage result/i.test(reason||'')?'Stage returned no usable result':'Paused',detail:[reason||'Paused; automatic retries are off.',facts].filter(Boolean).join(' — '),action:spent?'Resume adds one more pass of the same stages.':'Resume when you want execution to continue.'}];
    else if(status==='blocked'){
      const objective=state.objectives.find(o=>o.id===item.objectiveId);
      const changed=!run&&(!objective||scope(objective)!==item.scope||objective.planVersion!==item.planVersion);
      blockers=changed?[{code:'scope-changed',label:'Plan changed after handoff',detail:'Objective scope changed after handoff; execution needs a new handoff.',action:'Review the updated plan and send a new handoff.'}]:blockers.length?blockers:[{code:'handoff-blocked',label:'Needs attention',detail:reason||'The handoff requires attention.',action:'Review the captured scope and send a revised plan if needed.'}];
    }
    else if(status==='awaiting-verification')blockers=[{code:spent?'budget':'verification',label:spent?'Budget used up, checks unmet':'Awaiting verification',detail:[reason||'Acceptance evidence is still required.',facts].filter(Boolean).join(' — ')}];
    else if(run?.resourceWait)blockers=[{code:'run-resources',label:`${name(run.resourceWait.agent)} resources`,detail:reason||'Waiting for provider allowance.'}];
    else if(['completed','cancelled','failed'].includes(status))blockers=[];
    return { id:item.id, roomId:item.roomId, objectiveId:item.objectiveId, title:item.title, status, agent:item.agent, requestedAgent:item.requestedAgent??null, reason, blockers, checkedAt, retry, readyAt, canCheckNow:!closed&&!run&&item.status==='queued', executionStarted:!!run?.stages?.length, assignmentReason:item.assignmentReason??null, resourceDecision:item.resourceDecision??null, runId:run?.id??null, loop:developmentLoop(state,item), feedback:run?.feedback??null, createdAt:item.createdAt, updatedAt:run?.updatedAt??item.updatedAt, stage:run?.stages?.at(-1)?{type:run.stages.at(-1).type,agent:run.stages.at(-1).agent}:null };
  }
  const list = roomId => { const state = engine.snapshot().state; return entries(state).filter(h => h.roomId === roomId).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).map(h => presented(state, h)); };
  async function isAgentBusy(agent) {
    engine.coordination.reconcile();
    return engine.coordination.list({activeOnly:true,limit:500}).some(t=>t.provider===agent) || (await activity()).includes(agent);
  }
  async function update(id, patch) {
    const current = entries(engine.snapshot().state).find(h => h.id === id);
    if (!current || Object.entries(patch).every(([k,v]) => JSON.stringify(current[k]) === JSON.stringify(v))) return;
    await engine.transaction(state => {
      const item = entries(state).find(h => h.id === id); if (!item) return;
      const material=Object.entries(patch).some(([k,v])=>!['checkedAt','readyAt'].includes(k)&&diagnosticIdentity(item[k])!==diagnosticIdentity(v));
      Object.assign(item,patch,material?{updatedAt:now()}:{});
      if(material)engine.event(state,'handoff-updated',{handoffId:id,objectiveId:item.objectiveId,status:item.status,agent:item.agent,reason:item.reason});
    });
  }
  async function authorize(item, agent) {
    return engine.transaction(async state => {
      const current = entries(state).find(h => h.id === item.id), objective = state.objectives.find(o => o.id === item.objectiveId);
      if (!current || current.status !== 'queued') fail(409,'The handoff is no longer queued.');
      if (!objective || scope(objective) !== current.scope || objective.planVersion !== current.planVersion) fail(403,'The objective changed after handoff. Send the revised plan again before execution.');
      if (current.authorizedAgent === agent && isApprovalCurrent(objective)) return;
      const advice = recommendStrategy(objective,{preferences:state.preferences,history:state.runs.flatMap(r=>r.stages??[])});
      // Allocation never exceeds the providers and bounds authorized by the owner.
      const sequence = advice.sequence.slice(0,6).map(s=>({type:s.type,agent}));
      const config = { sequence, maxCycles:Math.min(2,advice.maxCycles), maxStages:Math.min(12,sequence.length*Math.min(2,advice.maxCycles)), maxDurationMs:3600000, stageTimeoutMs:1200000, maxParallelObjectives:1, providerCallLimits:{codex:0,claude:0}, maxReportedCostCents:null };
      config.providerCallLimits[agent] = config.maxStages;
      for (const command of [{action:'configureObjective',id:objective.id,config},{action:'approveObjective',id:objective.id}]) {
        const changed = await mutateOrchestration(state,{...command,requestId:'handoff-'+randomUUID(),expectedVersion:state.version},{actor:'owner',now:now()});
        for (const key of Object.keys(state)) delete state[key]; Object.assign(state,changed.state);
      }
      const saved = entries(state).find(h=>h.id===item.id), approved = state.objectives.find(o=>o.id===item.objectiveId);
      saved.planVersion=approved.planVersion; saved.authorizedAgent=agent; saved.agent=agent; saved.updatedAt=now();
      saved.allocation={maxStages:config.maxStages,maxCycles:config.maxCycles,maxDurationMs:config.maxDurationMs,sequence:config.sequence};
      engine.event(state,'handoff-authorized',{handoffId:item.id,objectiveId:item.objectiveId,agent,authorizationSource:'owner-together-handoff'});
    });
  }
  async function dispatch({roomId,id}={}) {
    if (closed) return;
    let res;
    try { res=typeof allocator==='function'?allocator():allocator; } catch { res=null; }
    const verdicts=new Map(),checkouts=new Map();
    const queued=entries(engine.snapshot().state).filter(h=>h.status==='queued'&&(!roomId||h.roomId===roomId)&&(!id||h.id===id)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
    for (const item of queued) {
      let state=engine.snapshot().state;
      const run=findRun(state,item);
      if(run){await update(item.id,{runId:run.id});continue;}
      const objective=state.objectives.find(o=>o.id===item.objectiveId);
      if(!objective||scope(objective)!==item.scope||objective.planVersion!==item.planVersion){
        const reason='Objective scope changed after handoff; execution needs a new handoff.';
        await update(item.id,{status:'blocked',reason,checkedAt:now(),readyAt:null,blockers:[{code:'scope-changed',label:'Plan changed after handoff',detail:reason,action:'Review the updated plan and send a new handoff.'}]});continue;
      }
      const blockers=[],providers=item.requestedAgent?[item.requestedAgent]:['codex','claude'],decisionKey=item.requestedAgent??'automatic';
      let verdict=null,allocationError=null;
      if(!res)allocationError='Queued; waiting for provider allowance evidence.';
      else try {
        if(!verdicts.has(decisionKey))verdicts.set(decisionKey,await res.decide({kind:'development',providers}));
        verdict=verdicts.get(decisionKey);
        if(!verdict||!Array.isArray(verdict.options))allocationError='Queued; provider availability could not be checked.';
      } catch {allocationError='Queued; provider availability could not be checked.';}
      const options=(verdict?.options??[]).filter(o=>providers.includes(o.provider));
      const selected=options.find(o=>o.provider===verdict?.choice&&o.allowed),candidate=selected??options[0];
      const agent=item.requestedAgent??selected?.provider??candidate?.provider??null;
      if(allocationError)blockers.push({code:'resources-unavailable',label:'Allowance evidence unavailable',detail:allocationError,action:'Wait for updated provider quota evidence.'});
      else if(!selected){
        for(const provider of providers){
          const option=options.find(o=>o.provider===provider);
          blockers.push({code:'resources-'+provider,label:name(provider)+' resources',detail:option?.reasons?.length?option.reasons.join('; '):'Waiting for a reported allowance within resource policy.',action:'Wait for allowance or review resource policy.'});
        }
      }
      // Report independent blockers together: an allowance wait must not conceal a dirty source.
      for(const provider of agent?[agent]:providers){
        try {if(await isAgentBusy(provider))blockers.push({code:'busy-'+provider,label:name(provider)+' is busy',detail:`${name(provider)} is queued; waiting for its current work to finish.`});}
        catch {blockers.push({code:'availability-'+provider,label:name(provider)+' availability unknown',detail:`Could not confirm ${name(provider)} is idle; execution is waiting.`});}
      }
      state=engine.snapshot().state;
      if(state.runs.some(live))blockers.push({code:'development-slot',label:'Development slot is busy',detail:`${name(agent)} is queued; the approved development slot is busy.`});
      const dependencies=objective.dependencies.filter(dependency=>!state.objectives.some(o=>o.id===dependency&&o.verificationStatus==='passed'&&o.implementationStatus==='integrated'));
      if(dependencies.length)blockers.push({code:'dependencies',label:'Prerequisites need verification',detail:'Queued; waiting for verified and integrated prerequisites: '+dependencies.map(dependency=>state.objectives.find(o=>o.id===dependency)?.title??dependency).join('; ')+'.'});
      let ready;
      try {
        if(!checkouts.has(objective.repoPath))checkouts.set(objective.repoPath,await preflight(objective.repoPath));
        ready=checkouts.get(objective.repoPath);
      } catch {ready={ready:false,code:'source-unavailable',reason:'Source checkout readiness could not be checked.'};}
      if(!ready?.ready)blockers.push({code:ready?.code??'source-checkout',label:ready?.code==='source-dirty'?'Source checkout has uncommitted changes':'Source checkout is not ready',detail:ready?.reason??'Source checkout readiness could not be checked.',action:ready?.code==='source-dirty'?'Commit or stash your changes before execution.':'Make the source Git repository accessible before execution.'});
      const checkedAt=now(),readyAt=selected?null:timestamp(verdict?.readyAt??candidate?.readyAt);
      const resourceDecision=verdict?{kind:'development',choice:selected?.provider??null,readyAt,source:'resource-policy-allocator',options:options.map(o=>({provider:o.provider,allowed:o.allowed,evidence:o.evidence??'unavailable',headroom:o.headroom??null,readyAt:timestamp(o.readyAt),reasons:o.reasons??[]}))}:null;
      const assignmentReason=item.requestedAgent?`${name(agent)} was requested by the owner; waiting for its allowance and availability.`:selected?`${name(agent)} has the most reported headroom among providers allowed by development policy.`:'Waiting for provider allowance within development policy.';
      await update(item.id,{agent,assignmentReason,resourceDecision,checkedAt,readyAt,blockers,reason:blockers.length?blockers.map(b=>b.detail).join(' '):'Captured handoff passed its current queue checks.'});
      if(blockers.length||!selected||closed)continue;
      try {
        await authorize(item,agent);
        if(closed)return;
        state=engine.snapshot().state;
        const started=await engine.start({objectiveId:item.objectiveId,expectedVersion:state.version,requestId:runRequest(item.id)});
        await update(item.id,{agent,runId:started.id,blockers:[],readyAt:null,reason:`Sent to development; ${name(agent)} is starting.`});
      } catch(e){
        const reason=('Queued; '+e.message).slice(0,700);
        await update(item.id,{agent,...(e.status===403?{status:'blocked'}:{}),reason,blockers:[{code:e.status===403?'scope-changed':'start-deferred',label:e.status===403?'Approval needs attention':'Execution is waiting',detail:reason}],checkedAt:now()});
      }
    }
  }
  async function enqueue({room,requestId,requestedAgent=null,release={integrate:false,push:false}}) {
    return serial(async()=>{
      if(closed)fail(503,'The development queue is shutting down.');
      if(!REQUEST.test(requestId??''))fail(400,'Supply a stable handoff request ID.');
      if(requestedAgent!==null&&!['codex','claude'].includes(requestedAgent))fail(400,'Choose Codex, Claude, or automatic assignment.');
      if(!release||typeof release!=='object'||Array.isArray(release)||Object.keys(release).some(k=>!['integrate','push'].includes(k))||typeof release.integrate!=='boolean'||typeof release.push!=='boolean'||release.push&&!release.integrate)fail(400,'Choose valid integration and push permissions.');
      release={integrate:release.integrate,push:release.push};
      const key='together_handoff_'+requestId;
      const receipt=engine.snapshot().state.operations[key];
      if(receipt){if(receipt.roomId!==room.id||(receipt.requestedAgent??null)!==requestedAgent)fail(409,'This handoff request belongs to another room or worker selection.');if(JSON.stringify(receipt.release??{integrate:false,push:false})!==JSON.stringify(release))fail(409,'This handoff request belongs to different release permissions.');return {...receipt.result,handoffs:list(room.id)};}
      if(room.rounds?.some(r=>live(r)))fail(409,'Wait for research and planning to finish before sending this plan.');
      // A new message cannot reassign work that an earlier authorization already captured.
      // Check before promotion so a conflicting request creates no partial objectives or receipt.
      if(requestedAgent&&list(room.id).some(h=>!['completed','cancelled','blocked','failed'].includes(h.status)&&h.requestedAgent!==requestedAgent))fail(409,'This conversation already has work assigned under another worker selection. Cancel that handoff before requesting a different worker.');
      const promoted=await promoteRoom({room,engine,repoPath});
      if(closed)fail(503,'The development queue is shutting down. The plan was retained as a proposal.');
      await engine.transaction(state=>{
        state.handoffs??=[];
        for(const id of promoted.objectiveIds){
          const previous=state.handoffs.filter(h=>h.objectiveId===id);
          const existing=previous.find(h=>h.status!=='cancelled');
          if(existing){
            if((existing.authorization?.release?.integrate??false)!==release.integrate||(existing.authorization?.release?.push??false)!==release.push)fail(409,'This task has different release permissions. Cancel the unstarted handoff before submitting new permissions.');
            if(requestedAgent&&(existing.requestedAgent??null)!==requestedAgent)fail(409,'This task already has a handoff under another worker selection. Revise the plan before requesting another worker.');
            continue;
          }
          if(state.handoffs.length>=1000)fail(413,'The development handoff archive is full.');
          const o=state.objectives.find(o=>o.id===id);
          if(o.approval||state.runs.some(r=>r.objectiveId===id)){
            if(requestedAgent&&previous.some(h=>(h.requestedAgent??null)!==requestedAgent))fail(409,'This task already started under another worker selection. Revise the plan before requesting another worker.');
            continue;
          }
          const at=now();state.handoffs.push({id:randomUUID(),roomId:room.id,objectiveId:id,title:o.title,status:'queued',agent:requestedAgent,requestedAgent,reason:'Sent to development; checking resources.',scope:scope(o),planVersion:o.planVersion,authorization:{source:'owner-together-handoff',at,requestId,providers:requestedAgent?[requestedAgent]:['codex','claude'],maxStages:12,maxCycles:2,maxDurationMs:3600000,noDeployment:true,noAutomaticReconciliation:!release.integrate,release:{...release}},createdAt:at,updatedAt:at});
          state.handoffs.at(-1).planningEvidence={roomVersion:room.version??null,roundId:room.rounds?.at(-1)?.id??null,discussionRecorded:!!room.messages?.some(m=>['codex','claude','grok','antigravity'].includes(m.author)),planPath:room.planDir+'/PLAN.md'};
        }
        state.operations[key]={roomId:room.id,requestedAgent,release:{...release},result:promoted};
        engine.event(state,'together-handoff',{roomId:room.id,objectiveIds:promoted.objectiveIds,requestId,requestedAgent,authorizationSource:'owner'});
      });
      await dispatch();
      return {...promoted,handoffs:list(room.id)};
    });
  }
  async function control({roomId,id,action,requestId}) {
    return serial(async()=>{
      if(!REQUEST.test(requestId??'')||!['pause','resume','cancel','back'].includes(action))fail(400,'Supply a valid handoff control.');
      const state=engine.snapshot().state,item=entries(state).find(h=>h.id===id&&h.roomId===roomId);
      if(!item)fail(404,'Handoff not found in this conversation.');
      const key='handoff_control_'+requestId,fingerprint=JSON.stringify([roomId,id,action]);
      const prior=state.operations[key];if(prior){if(prior.fingerprint!==fingerprint)fail(409,'This control request belongs to another action.');return {handoffs:list(roomId)};}
      const run=findRun(state,item);
      if(action==='back'&&run)fail(409,'This task already started; only waiting tasks can move to the back.');
      if(run)await engine.control({runId:run.id,action,requestId:'handoff-'+createHash('sha256').update(requestId).digest('hex'),expectedVersion:state.version});
      else {
        if(!(['queued','paused'].includes(item.status)||(action==='cancel'&&['blocked','failed'].includes(item.status))))fail(409,'This handoff has already ended or needs a revised plan.');
        if(action==='back'&&!['queued','paused'].includes(item.status))fail(409,'Only waiting tasks can move to the back.');
        // State and receipt are one durable commit: retrying after a lost response cannot undo or repeat a control.
        await engine.transaction(s=>{
          const saved=entries(s).find(h=>h.id===id&&h.roomId===roomId);
          if(action==='back'){Object.assign(saved,{createdAt:now(),updatedAt:now(),reason:'Moved to the back of the queue.'});s.operations[key]={fingerprint};engine.event(s,'handoff-control',{handoffId:id,action,requestId});return;}
          Object.assign(saved,{status:action==='resume'?'queued':action==='cancel'?'cancelled':'paused',reason:action==='resume'?'Owner resumed the development queue.':action==='cancel'?'Cancelled by owner.':'Paused by owner.',updatedAt:now()});
          s.operations[key]={fingerprint};engine.event(s,'handoff-control',{handoffId:id,action,requestId});
        });
        return {handoffs:list(roomId)};
      }
      await engine.transaction(s=>{s.operations[key]={fingerprint};engine.event(s,'handoff-control',{handoffId:id,action,requestId});});
      return {handoffs:list(roomId)};
    });
  }
  async function check({roomId,id}={}) {
    return serial(async()=>{
      if(closed)fail(503,'The development queue is shutting down.');
      if(!ID.test(roomId??'')||(id!==undefined&&!ID.test(id??'')))fail(400,'Choose a valid conversation and handoff to check.');
      if(id&&!entries(engine.snapshot().state).some(h=>h.id===id&&h.roomId===roomId))fail(404,'Handoff not found in this conversation.');
      await dispatch({roomId,id});
      return {handoffs:list(roomId),checkedAt:now()};
    });
  }
  const tick=()=>serial(dispatch);
  const timer=setInterval(()=>{nextAutomaticCheckAt=new Date(Date.parse(now())+intervalMs).toISOString();tick().catch(e=>log('Together queue: '+e.message));},intervalMs);timer.unref?.();
  // Recovered queued entries are safe to reconsider; interrupted native stages are never retried here.
  queueMicrotask(()=>tick().catch(e=>log('Together queue: '+e.message)));
  return {enqueue,list,control,check,tick,isAgentBusy,close(){closed=true;clearInterval(timer);}};
}
