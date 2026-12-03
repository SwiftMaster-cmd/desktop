import {createHash} from 'node:crypto';

export const DEVELOPMENT_LOOP_STEPS = Object.freeze([
  ['discussion','Together discussion'],['plan','Shared plan'],['handoff','Server handoff receipt'],
  ['objective','Captured objective'],['resources','Resource admission'],['execution','Implementation and review'],
  ['verification','Acceptance checks'],['release','Integration and release evidence'],['feedback','Results back to Together'],
].map(([id,title],index)=>Object.freeze({id,title,number:index+1})));

export const runForHandoff=(state,handoff)=>state.runs.find(run=>run.id===handoff.runId||run.requestId==='together-run-'+handoff.id);
const settled=run=>run&&!['queued','running'].includes(run.status);
const clean=value=>String(value??'').replace(/[`\r\n]/g,' ').slice(0,1200);
export function developmentResult(run,objective){
  const checks=run.acceptance?.checks??[],last=run.stages?.at(-1);
  return {runId:run.id,title:objective?.title??'Development task',status:run.status,reason:run.reason??'',
    stages:(run.stages??[]).map(stage=>({type:stage.type,agent:stage.agent,status:stage.status})),
    acceptance:{status:run.acceptance?.status??'pending',verified:run.acceptance?.verified===true,passed:checks.filter(c=>c.status==='passed'&&c.verified).length,total:objective?.acceptanceCriteria?.length??checks.length},
    commit:run.checkpoints?.at(-1)?.commit??null,reconciliation:run.reconciliation??null,push:run.push??null,
    integrating:!!run.integrating,integrationError:run.integrationError??null,issues:last?.result?.unresolvedIssues??[]};
}
export const resultSignature=result=>createHash('sha256').update(JSON.stringify(result)).digest('hex');
export function resultText(result){
  const release=result.push?.status==='pushed'?'Pushed '+clean(result.push.commit??result.reconciliation?.commit):result.reconciliation?.status==='integrated'?'Integrated '+clean(result.reconciliation.commit):result.integrationError?'Integration blocked: '+clean(result.integrationError):result.integrating?'Integration is running.':'Integration has not completed.';
  return [clean(result.title),`Run ${result.runId}: ${result.status}.`,clean(result.reason),
    `Stages: ${result.stages.map(s=>`${s.type}/${s.agent} ${s.status}`).join(', ')||'none started'}.`,
    `Acceptance: ${result.acceptance.passed}/${result.acceptance.total} verified; ${result.acceptance.status}.`,
    result.commit?'Checkpoint: '+result.commit:null,release,
    result.push?.status==='failed'?'Push failed: '+clean(result.push.reason):null,
    result.push?.status==='disabled'?'Push disabled by host policy.':null,
    result.issues.length?'Open issues: '+result.issues.slice(0,5).map(clean).join('; '):null,
    'This server receipt is available to the next Together planning round. Runtime deployment is not asserted.',
  ].filter(Boolean).join('\n\n');
}

export function developmentLoop(state,handoff){
  const objective=state.objectives.find(o=>o.id===handoff.objectiveId),run=runForHandoff(state,handoff);
  const passed=run?.acceptance?.status==='passed'&&run.acceptance.verified===true;
  const wantsPush=handoff.authorization?.release?.push===true;
  const release=run?.push?.status==='pushed'?'passed':['failed','disabled'].includes(run?.push?.status)||run?.integrationError||run?.reconciliation?.status==='blocked'?'blocked':run?.integrating?'running':run?.reconciliation?.status==='integrated'&&!wantsPush?'passed':'pending';
  const states=[handoff.planningEvidence?.discussionRecorded?'recorded':'unverified','recorded','recorded',objective?'recorded':'blocked',run?.resourceWait?'waiting':run?'passed':handoff.resourceDecision?.choice?'passed':'waiting',run?.status==='completed'?'passed':run?.stages?.length?(settled(run)?'waiting':'running'):'pending',passed?'passed':run?.acceptance?.status==='failed'?'blocked':run?.acceptance?.status==='manual-required'?'waiting':'pending',release,run?.feedback?.signature&&run.feedback.signature===resultSignature(developmentResult(run,objective))?'recorded':run?.feedbackError?'blocked':'pending'];
  return {schema:1,steps:DEVELOPMENT_LOOP_STEPS.map((step,index)=>({...step,status:states[index]})),
    releasePermissions:handoff.authorization?.release??{integrate:false,push:false},feedbackError:run?.feedbackError??null,
    runId:run?.id??null,sourceCommit:run?.reconciliation?.commit??null,push:run?.push?.status??'not-recorded',runtimeVerified:false};
}

// Receipts are persisted in the original room; no model turn is started by feedback.
export function createDevelopmentFeedback({engine,room,log=()=>{},delayMs=100}){
  let closed=false,timer=null,work=null;
  const flush=()=>{
    if(closed)return Promise.resolve();
    if(work)return work.then(()=>flush());
    work=(async()=>{
      const state=engine.read();
      for(const handoff of state.handoffs??[]){
        if(closed)break;
        const run=runForHandoff(state,handoff);if(!settled(run))continue;
        const result=developmentResult(run,state.objectives.find(o=>o.id===run.objectiveId)),signature=resultSignature(result);
        if(run.feedback?.signature===signature)continue;
        try{
          const receipt=await room.recordDevelopmentFeedback({roomId:handoff.roomId,runId:run.id,signature,text:resultText(result)});
          if(closed)break;
          await engine.transaction(current=>{const saved=current.runs.find(r=>r.id===run.id);if(!saved||saved.feedback?.signature===signature)return;
            saved.feedback={signature,messageId:receipt.messageId,roomId:handoff.roomId,deliveredAt:new Date().toISOString()};saved.feedbackError=null;
            engine.event(current,'development-feedback-recorded',{runId:run.id,objectiveId:run.objectiveId,roomId:handoff.roomId,messageId:receipt.messageId});});
        }catch(e){
          const reason=String(e?.message??e).slice(0,500);log('Development feedback: '+reason);
          if(!closed&&engine.read().runs.find(r=>r.id===run.id)?.feedbackError!==reason)await engine.transaction(current=>{const saved=current.runs.find(r=>r.id===run.id);if(!saved||saved.feedbackError===reason)return;saved.feedbackError=reason;engine.event(current,'development-feedback-blocked',{runId:run.id,objectiveId:run.objectiveId,roomId:handoff.roomId,reason});});
        }
      }
    })().finally(()=>{work=null;});
    return work;
  };
  const schedule=()=>{if(closed||timer)return;timer=setTimeout(()=>{timer=null;flush().catch(e=>log('Development feedback: '+e.message));},delayMs);timer.unref?.();};
  engine.on('snapshot',schedule);schedule();
  const retries=setInterval(schedule,30000);retries.unref?.();
  return {flush,close(){closed=true;clearTimeout(timer);clearInterval(retries);engine.off('snapshot',schedule);return work??Promise.resolve();}};
}
