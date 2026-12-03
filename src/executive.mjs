import {planConnections,validateConnectEvidence} from './cognitive-connect.mjs';
import {fingerprint,queueWork,chicagoDay,appendEvent,fail} from './intelligence-heartbeat.mjs';
import {cognitiveOperation,attachAlgorithmReceipt} from './cognitive-operations.mjs';
import {safeSourceVersion} from './source-version.mjs';
export {safeSourceVersion} from './source-version.mjs';
const canonicalRef=ref=>ref.replace(/^insight:/,'intelligence:').replace(/^harvest:/,'contacts:');
const unique=values=>[...new Set(values)].sort();
const rank={high:0,normal:1,low:2};
export const technicalOperations=['verify','reconcile','prioritize'];
function decision(root,job,{mode,ai,scan,now,deterministicOnly}){
 if(!root.config.enabled)return 'Owner paused intelligence.';
 if(!['queued','retry'].includes(job.state))return job.notice??job.failure??'Work is '+job.state+'.';
 if(job.nextAttemptAt>now)return 'Retry time has not arrived.';
 if(job.attempts>=3)return 'Attempt limit reached.';
 if(mode.unavailable)return 'Mode or source freshness is unavailable.';
 if(['rest','vent'].includes(mode.effectiveMode))return 'Respect '+mode.effectiveMode+' mode; no automatic demand.';
 if(job.type==='recall')return ['livingContext','foundations','notes','contacts','calendar','reminders'].some(m=>!root.config.trackedModules.includes(m))?'Scoped Recall adapter requires all original briefing sources to be permitted.':job.query?null:'Recall needs an explicit retrieval topic.';
 if(!['dashboard','radar'].includes(job.type))return 'No automatic executor is installed for this work type.';
 if(deterministicOnly)return 'This tick permits deterministic operations only.';
 if(!ai.config?.credential)return 'No saved Site AI credential is configured.';
 if(root.config.aiModules.length&&!ai.config.shareContext)return 'Saved-context sharing is off.';
 if(root.config.aiModules.some(m=>!scan.snapshots[m]))return 'An allowed synthesis source is unavailable.';
 if(job.type==='dashboard'&&!root.config.aiModules.length)return 'No personal synthesis sources are permitted.';
 const budget=root.budgets[chicagoDay(now)]??{reservedCents:0,count:0};
 if(budget.reservedCents+5>root.config.dailyLimitCents||budget.count>=root.config.maxRunsPerDay)return 'Existing daily spending/execution limit reached.';
 return null;
}
export function planExecutive(root,input){
 const {scan,mode,affected=[],changedReferences=[],now}=input;
 const connect=planConnections(scan,root.config.trackedModules,{enabled:root.config.enabled,mode:mode.effectiveMode,unavailable:mode.unavailable});
 const stale=[...(mode.outdatedInsights??[]),...(mode.unverifiedInsights??[])];
 const expected=new Map();for(const insight of stale)for(const r of insight.affectedRecords??[])if(r.expectedVersion!==undefined)expected.set(r.reference,r.expectedVersion);
 const allReferences=unique([...scan.coverage.filter(c=>c.status!=='available').flatMap(c=>Object.keys(root.snapshots[c.module]??{})),...changedReferences,...stale.flatMap(r=>(r.affectedRecords??[]).map(v=>v.reference))]);
 const sourceReferences=allReferences.slice(0,100),sourceVersions={},sourceChecks=sourceReferences.map(reference=>{
  const ref=canonicalRef(reference),module=ref.split(':')[0],snapshot=scan.snapshots[module];const current=snapshot?.[ref];
  if(current)sourceVersions[reference]=current.version??null;
  const status=!root.config.trackedModules.includes(module)?'unknown':!snapshot?'unavailable':!current?'outdated':current.version===null?'unknown':expected.has(reference)&&expected.get(reference)!==current.version?'outdated':'current';
  return {reference,status,reason:status==='current'?'Current permitted source identity/version observed.':status==='outdated'?'Source is missing or its version differs from the dependent output.':status==='unavailable'?'Source could not be read; previous evidence is not empty.':'Identity/version is outside verified coverage.',expectedVersion:expected.get(reference)??null,currentVersion:current?.version??null};
 });
 const affectedOutputs=affected.flatMap(c=>(c.outputs??[]).map(o=>({compositionId:c.compositionId,outputId:o.id}))),allAffectedReferences=unique([...stale.map(r=>'insight:'+r.id),...affected.map(c=>'composition:'+c.compositionId)]),affectedReferences=allAffectedReferences.slice(0,100);
 const preservedCorrections=unique([...(input.protectedOutputs??[]).map(o=>'composition:'+o.compositionId),...stale.filter(r=>r.protected).map(r=>'insight:'+r.id)]).slice(0,100);
 const jobs=Object.values(root.jobs).filter(j=>j.state!=='complete').map(j=>({...j,deferReason:decision(root,j,input)})).sort((a,b)=>Number(!!a.deferReason)-Number(!!b.deferReason)||(rank[a.priority]??1)-(rank[b.priority]??1)||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
 const candidates=jobs.slice(0,100).map(job=>({id:job.id,reason:job.reason,priority:job.priority,state:job.state,version:job.version,deferReason:job.deferReason}));
 const orderedIds=candidates.filter(c=>!c.deferReason).map(c=>c.id),deferredIds=candidates.filter(c=>c.deferReason).map(c=>c.id);
 return {connect,affectedCoverage:{total:allAffectedReferences.length,returned:affectedReferences.length,truncated:allAffectedReferences.length>100},sourceReferences,sourceVersions,sourceChecks,affectedOutputs,protectedOutputs:input.protectedOutputs??[],sourceCoverage:scan.coverage,referenceCoverage:{total:allReferences.length,checked:sourceReferences.length,truncated:allReferences.length>100},candidateCoverage:{total:jobs.length,inspected:candidates.length,truncated:jobs.length>100},verify:{checks:sourceChecks.map(({reference,status,reason})=>({reference,status,reason}))},reconcile:{affectedReferences,unresolvedReferences:affectedReferences,preservedCorrections},prioritize:{orderedIds,reasons:candidates.map(c=>c.deferReason??c.reason),deferredIds},candidates,decisions:[...technicalOperations.map(operationId=>({operationId,state:'executed',reason:'Existing source/version and queue algorithms; no source-content mutation or model call.'})),{operationId:'connect',state:connect.operationResult?'executed':'deferred',reason:connect.reason},{operationId:'recall',state:candidates.some(c=>orderedIds.includes(c.id)&&root.jobs[c.id].type==='recall')?'eligible':'deferred',reason:'Recall is dispatched only for an explicit permitted topic; general synthesis keeps its existing retrieval path.'},{operationId:'consolidate',state:'deferred',reason:'Owner confirmation is required. No automatic merge is installed.'}],mode:mode.effectiveMode??null,attention:'Retain technical evidence without creating user tasks or notifications.'};
}
export async function coordinateExecutive({transact,tools,tickId,configVersion,...input}){
 return transact(async root=>{
  if(root.tickLease?.id!==tickId||!(Date.parse(root.tickLease?.expiresAt)>Date.now())||!root.config.enabled||root.config.version!==configVersion)fail(409,'Executive coordination stopped because the tick lease or owner controls changed.');
  // A completed general generation is not proof that its original stale outputs were revised.
  const stale=[...(input.mode.outdatedInsights??[]),...(input.mode.unverifiedInsights??[])];
  if(!input.mode.unavailable){
   const legacy=stale.map(({id,version,expired,reviewDue,affectedRecords})=>({id,version,expired,reviewDue,affectedRecords}));
   const reviewId=stale.length?'review_'+(await fingerprint(legacy)).slice(0,48):null;
   for(const job of Object.values(root.jobs).filter(j=>j.executiveManaged&&j.id!==reviewId&&j.state==='deferred')){job.state='complete';job.version++;job.resolution=reviewId?'superseded':'no-longer-detected';job.notice='Coordination entry replaced by current dependency evidence; this does not assert that old content was rewritten.';}
   if(reviewId){const outputs=unique(stale.map(r=>'insight:'+r.id)),refs=unique(stale.flatMap(r=>(r.affectedRecords??[]).map(v=>v.reference)));
    const job=queueWork(root,{id:reviewId,type:'dashboard',priority:'high',references:refs,reason:'Dependent insights remain stale or unverified; generation alone did not reconcile them.'},input.now);
    // Uncertain submissions must remain visible to the existing known-publication recovery path.
    // Dependency deferral cannot settle their execution outcome or authorize another model call.
    if(!['claimed','uncertain'].includes(job.state)){
     const reason=stale.some(r=>r.protected)?'Some outputs contain owner corrections or disputed feedback. Preserve them for review.':input.mode.unverifiedInsights?.length?'Some dependencies are unverified; no automatic freshness claim is permitted.':'Targeted insight reassessment is required; deterministic reconciliation identifies dependencies but does not rewrite interpretations.';
     if(job.state!=='deferred'||JSON.stringify(job.unresolvedReferences)!==JSON.stringify(outputs)||job.notice!==reason){job.state='deferred';job.version++;job.notice=reason;job.unresolvedReferences=outputs;job.references=refs;job.executiveManaged=true;job.resolution='unresolved';}
    }
   }
  }
  const plan=planExecutive(root,input),versions=Object.fromEntries([...technicalOperations,'connect'].map(id=>[id,cognitiveOperation(root,id,tools).version]));
  const signature=await fingerprint({connect:plan.connect,snapshots:input.scan.snapshots,coverage:input.scan.coverage,mode:input.mode,affected:input.affected,candidates:plan.candidates,versions,configVersion,deterministicOnly:input.deterministicOnly,ai:{savedAt:input.ai.config?.savedAt??null,configured:!!input.ai.config?.credential,shareContext:!!input.ai.config?.shareContext},budget:root.budgets[chicagoDay(input.now)]??null});
  if(root.executive?.signature===signature){root.executive.checkedAt=input.now;return {...root.executive,reusedEvidence:true,orderedIds:plan.prioritize.orderedIds};}
  const sequence=(root.executive?.sequence??0)+1,receiptIds=[];for(const id of technicalOperations){
   const operationInput=id==='verify'?{sourceReferences:plan.sourceReferences,sourceVersions:Object.fromEntries(plan.sourceChecks.map(c=>[c.reference,c.expectedVersion]))}:id==='reconcile'?{changedReferences:plan.sourceReferences,sourceVersions:plan.sourceVersions}:{candidates:plan.candidates.map(({id,reason,priority})=>({id,reason,priority})),constraints:['Owner pause, mode and permitted sources','Existing leases, retry windows and spending limits','No automatic consolidation or user tasks']};const operationResult=plan[id];validateTechnicalResult(id,operationResult);const receipt={id:'algorithm_'+sequence+'_'+signature.slice(0,40)+'_'+id,kind:'cognitive-operation',cognitiveOperationId:id,definitionVersion:versions[id],executionMethod:'algorithm',executionMode:'heartbeat',status:'complete',coverageStatus:(plan.sourceCoverage.some(c=>c.status!=='available')||plan.verify.checks.some(c=>['unknown','unavailable'].includes(c.status)))?'partial':'complete',startedAt:input.now,finishedAt:new Date().toISOString(),sourceReferences:plan.sourceReferences,sourceVersions:plan.sourceVersions,sourceCoverage:plan.sourceCoverage,outputIds:id==='reconcile'?plan.reconcile.affectedReferences:id==='prioritize'?plan.prioritize.orderedIds:[],operationInput,operationResult,sourceChecks:plan.sourceChecks,dependencyEvidence:id==='reconcile'?{affectedOutputs:plan.affectedOutputs,preservedOutputCorrections:plan.protectedOutputs}:undefined,notice:id==='reconcile'?'Identified affected/unresolved identities; no source or insight was rewritten.':'Deterministic technical contract executed; this is not semantic truth validation.'};
   root.runs.push(receipt);attachAlgorithmReceipt(root,receipt);receiptIds.push(receipt.id);
  }
  let connectSignature=null,connectReceiptId=null;
  if(plan.connect.operationResult){
   const c=plan.connect;validateConnectEvidence(c.operationInput,c.operationResult,c.operationInput.sourceVersions);
   connectSignature=await fingerprint({input:c.operationInput,result:c.operationResult,coverage:c.coverage,definitionVersion:versions.connect,mode:plan.mode});
   const previous=root.executive;
   if(previous?.connectSignature===connectSignature&&root.runs.some(r=>r.id===previous.connectReceiptId&&r.cognitiveOperationId==='connect'))connectReceiptId=previous.connectReceiptId;
   else{
    connectReceiptId='algorithm_'+sequence+'_'+signature.slice(0,40)+'_connect';
    const receipt={id:connectReceiptId,kind:'cognitive-operation',cognitiveOperationId:'connect',definitionVersion:versions.connect,executionMethod:'algorithm',executionMode:'heartbeat',status:'complete',coverageStatus:c.coverage.unknown||c.coverage.excluded||c.coverage.truncated?'partial':'complete',startedAt:input.now,finishedAt:new Date().toISOString(),sourceReferences:c.operationInput.sourceReferences,sourceVersions:c.operationInput.sourceVersions,outputIds:[],operationInput:c.operationInput,operationResult:c.operationResult,connectionCoverage:c.coverage,semanticValidation:{status:'not-performed',notice:'Observation of explicit stored links; relationship labels are untrusted source data, not verified semantic truth or newly inferred connections.'},notice:c.reason};
    root.runs.push(receipt);attachAlgorithmReceipt(root,receipt);
   }
   receiptIds.push(connectReceiptId);
  }
  root.executive={schemaVersion:1,sequence,signature,connectSignature,connectReceiptId,connectionCoverage:plan.connect.coverage,checkedAt:input.now,mode:plan.mode,receiptIds,decisions:plan.decisions,orderedIds:plan.prioritize.orderedIds,deferred:plan.candidates.filter(c=>c.deferReason).map(c=>({jobId:c.id,reason:c.deferReason})),unresolvedReferences:plan.reconcile.unresolvedReferences,referenceCoverage:plan.referenceCoverage,candidateCoverage:plan.candidateCoverage,affectedCoverage:plan.affectedCoverage,attention:plan.attention};
  appendEvent(root,{kind:'execution',action:'cognitive.coordinated',source:'cognitive-registry',operationId:tickId,references:plan.sourceReferences,summary:'Deterministic Verify, Reconcile and Prioritize executed. Unresolved work retains explicit reasons; no user tasks or source edits.'},input.now);
  return {...root.executive,reusedEvidence:false};
 });
}

export function validateTechnicalResult(id,result){
 const strings=v=>Array.isArray(v)&&v.length<=100&&new Set(v).size===v.length&&v.every(s=>typeof s==='string'&&s.length>0&&s.length<=160);
 const keys=id==='verify'?['checks']:id==='reconcile'?['affectedReferences','unresolvedReferences','preservedCorrections']:id==='prioritize'?['orderedIds','reasons','deferredIds']:[];
 if(!keys.length||!result||Object.keys(result).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(result,k)))fail(503,'Technical operation output violated its registered contract.');
 if(id==='verify'){if(!Array.isArray(result.checks)||result.checks.length>100||result.checks.some(c=>Object.keys(c).some(k=>!['reference','status','reason'].includes(k))||!strings([c.reference])||!['current','outdated','unavailable','unknown'].includes(c.status)||typeof c.reason!=='string'||!c.reason.length||c.reason.length>2000))fail(503,'Verify output violated its registered contract.');}
 else if(id==='reconcile'){if(keys.some(k=>!strings(result[k])))fail(503,'Reconcile output violated its registered contract.');}
 else if(!strings(result.orderedIds)||!strings(result.deferredIds)||!Array.isArray(result.reasons)||result.reasons.length>100||result.reasons.some(v=>typeof v!=='string'||!v.length||v.length>2000))fail(503,'Prioritize output violated its registered contract.');
}
