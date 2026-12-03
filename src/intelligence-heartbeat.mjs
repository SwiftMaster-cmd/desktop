import {AppError} from './item.mjs';
export const heartbeatModules=['livingContext','foundations','notes','shortcuts','contacts','calendar','reminders','intelligence','compositions','development'];
export const aiModules=['livingContext','foundations','notes','contacts','calendar','reminders'];
export const validRequest=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{20,60}$/.test(id);
export const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
export const fingerprint=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(value)))))].map(v=>v.toString(16).padStart(2,'0')).join('');
export const fail=(status,message)=>{throw new AppError(status,message);};
export const chicagoDay=now=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
export function emptyHeartbeat(){return {format:'desktop-intelligence-heartbeat',version:1,sequence:0,events:[],snapshots:{},jobs:{},runs:[],operations:{},budgets:{},config:{version:0,enabled:false,interactions:true,dailyLimitCents:50,maxRunsPerDay:6,trackedModules:[...heartbeatModules],aiModules:['livingContext','foundations']},lastScan:null};}
export function appendEvent(root,event,now=new Date().toISOString()){
 if(root.events.length>=4000)fail(413,'Event history capacity reached. Export history before expanding storage; no events were deleted.');
 const saved={schemaVersion:1,id:'event_'+(root.sequence+1),sequence:++root.sequence,observedAt:now,occurredAt:null,operationId:null,actor:'worker',source:'desktop',references:[],...event};
 root.events.push(saved);return saved;
}
export function queueWork(root,{id,type,references=[],priority='normal',reason},now){
 if(root.jobs[id])return root.jobs[id];
 if(Object.keys(root.jobs).length>=200)fail(413,'Intelligence work history is full. Export before expanding storage.');
 return root.jobs[id]={id,type,priority,reason,references:[...new Set(references)],state:'queued',version:1,attempts:0,createdAt:now,nextAttemptAt:now};
}
export function reconcileSnapshots(root,scan,now=new Date().toISOString()){
 const changed=[];for(const coverage of scan.coverage){if(coverage.status!=='available')continue;const module=coverage.module,current=scan.snapshots[module],previous=root.snapshots[module];
  if(!previous)appendEvent(root,{kind:'baseline',action:'source.baseline',module,summary:'Initial observed source baseline; historical creation times are unknown.',recordCount:Object.keys(current).length},now);
  else for(const reference of [...new Set([...Object.keys(previous),...Object.keys(current)])].sort()){
   const before=previous[reference],after=current[reference];if(before?.digest===after?.digest)continue;
   const event=appendEvent(root,{kind:'source-change',action:!before?'record.observed':!after?'record.missing':'record.changed',module,references:[reference],previousVersion:before?.version??null,currentVersion:after?.version??null,summary:'Observed source identity/version change; original content remains in its module.'},now);changed.push(...event.references);
  }root.snapshots[module]=current;
 }root.lastScan={checkedAt:now,coverage:scan.coverage,changedReferences:changed};return changed;
}
export function claimWork(root,{jobId,workerId,tickId},now=new Date().toISOString()){
 if(!root.config.enabled)fail(403,'Intelligence heartbeat is paused.');
 if(typeof workerId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(workerId))fail(400,'Supply a safe worker ID.');
 if(root.tickLease?.expiresAt>now&&root.tickLease.id!==tickId)fail(409,'Another intelligence execution holds the account lease.');
 const active=Object.values(root.jobs).find(job=>job.state==='claimed'&&job.leaseExpiresAt>now);if(active)fail(409,'Another intelligence work item holds the account lease.');
 const job=root.jobs[jobId];if(!job||!['queued','retry'].includes(job.state)||job.nextAttemptAt>now)fail(409,'This work item is not ready to claim.');
 if(job.attempts>=3)fail(409,'Work item reached its retry limit.');
 Object.assign(job,{state:'claimed',version:job.version+1,workerId,attempts:job.attempts+1,claimedAt:now,leaseExpiresAt:new Date(Date.parse(now)+300000).toISOString(),policyVersion:root.config.version,providerStarted:false});
 return job;
}
export function recoverWork(root,now=new Date().toISOString()){
 for(const job of Object.values(root.jobs).filter(job=>job.state==='claimed'&&job.leaseExpiresAt<=now)){
  job.version++;job.state=(job.providerStarted||job.publicationId)?'uncertain':job.attempts>=3?'failed':'retry';job.nextAttemptAt=new Date(Date.parse(now)+900000).toISOString();job.failure=(job.providerStarted||job.publicationId)?'A provider request may have been submitted. Automatic replay is stopped to avoid duplicate spending.':'Lease expired before provider submission; bounded retry scheduled.';
  root.runs.push({id:'recovery_'+job.id+'_'+job.attempts,jobId:job.id,status:job.state,finishedAt:now,notice:job.failure});
 }
}
// Rotate receipt inspection only; this never changes execution priority or resubmits work.
export function publicationRecoveryBatch(root){
 const ids=Object.keys(root.jobs).filter(id=>id.length>0&&id.length<=200&&root.jobs[id]?.state==='uncertain'&&root.jobs[id].aiRequestId).sort();
 const cursor=typeof root.publicationRecoveryCursor==='string'&&root.publicationRecoveryCursor.length<=200?root.publicationRecoveryCursor:'';
 return [...ids.filter(id=>id>cursor),...ids.filter(id=>id<=cursor)].slice(0,5);
}
export function reserveAutomatic(root,job,now=new Date().toISOString()){
 const day=chicagoDay(now),budget=root.budgets[day]??={reservedCents:0,reportedMicroDollars:0,count:0};
 if(budget.reservedCents+5>root.config.dailyLimitCents||budget.count>=root.config.maxRunsPerDay)fail(429,'Automatic intelligence reached its daily spending/execution limit.');
 budget.reservedCents+=5;budget.count++;job.providerStarted=true;job.budgetDay=day;job.reservedCents=(job.reservedCents??0)+5;
 return {day,reservedCents:5};
}
export function assertClaim(root,args,now=new Date().toISOString()){
 const job=root.jobs[args.jobId];if(!job||job.state!=='claimed'||job.version!==args.expectedVersion||job.workerId!==args.workerId||job.leaseExpiresAt<=now)fail(409,'Intelligence lease changed or expired. Read the work queue before retrying.');
 if(!root.config.enabled||root.config.version!==job.policyVersion)fail(409,'Intelligence permissions/pause changed. Stop this run.');
 return job;
}
export function intelligenceRuntime(root,now=new Date().toISOString()){
 const age=Date.parse(now)-Date.parse(root.lastTickAt),status=!root.config.enabled?'paused':!root.config.scheduleId?'not-linked':!Number.isFinite(age)||age< -60000?'unverified':age>90*60000?'overdue':'recent-tick';
 return {kind:'cloud-worker',status,websiteRequired:false,laptopRequired:false,lastTickAt:root.lastTickAt??null,scheduleId:root.config.scheduleId??null,notice:'A recent tick is execution evidence, not a continuous-process or uptime guarantee. Provider adapters on the laptop still require the laptop.'};
}
export function heartbeatSummary(root,now=new Date().toISOString()){
 const {events,snapshots,operations,cognitiveRegistry,publicationRecoveryCursor,...safe}=root;return {...safe,runtime:intelligenceRuntime(root,now),jobs:undefined,jobCounts:Object.fromEntries(['queued','claimed','retry','complete','failed','uncertain','deferred'].map(state=>[state,Object.values(root.jobs).filter(j=>j.state===state).length])),runs:root.runs.slice(-20).reverse(),receiptCount:root.runs.length,eventCursor:String(root.sequence),eventCount:events.length,sourceCount:Object.values(snapshots).reduce((n,rows)=>n+Object.keys(rows).length,0),budget:{day:chicagoDay(now),...(root.budgets[chicagoDay(now)]??{reservedCents:0,reportedMicroDollars:0,count:0}),limitCents:root.config.dailyLimitCents},notice:'Source changes are observed by scheduled polling, not provider push. Interaction events contain registered control metadata only. In-flight provider requests can still be billed after pause.'};
}
