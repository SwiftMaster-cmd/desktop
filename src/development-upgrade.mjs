import {AppError} from './item.mjs';
const fail=(s,m)=>{throw new AppError(s,m);};
const text=(v,name,max=4000,required=false)=>{if(typeof v!=='string'||v.length>max||required&&!v.trim())fail(400,`${name} must be ${required?'nonempty ':''}text up to ${max} characters.`);return v.trim();};
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const fingerprint=async v=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(v)))))].map(v=>v.toString(16).padStart(2,'0')).join('');
export const upgradePolicy=Object.freeze({maxStartsPerDay:24,maxAttemptsPerProposalPerDay:2,taskMinutes:30,leaseMinutes:40,maxChangedFiles:30,maxChangedLines:3000,requiredChecks:['npm test','npm run build','npm run validate:site'],scope:'Automatic implementation and verified publication, including larger changes. New credentials, new spending, destructive data operations, permission expansion and changes to the automation’s own policy require owner input.'});
const dayKey=now=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
export function upgradeSnapshot(root,{now=new Date().toISOString()}={}){
 const active=root.activeUpgrade??null,runs=(root.upgradeRuns??[]).slice().reverse(),day=dayKey(now),usage=root.upgradeUsage?.[day]??{starts:0,proposals:{}};
 return {policy:upgradePolicy,active,lastRun:runs[0]??null,runs:runs.slice(0,20),startsToday:usage.starts,expired:!!active&&Date.parse(active.leaseExpiresAt)<=Date.parse(now),mode:root.reviewConfig?.mode??'review'};
}
export async function applyUpgradeMutation(root,name,args,{now=new Date().toISOString(),actor='assistant'}={}){
 const fields=name==='begin_development_upgrade'?['proposalId','expectedProposalVersion','baseCommit','requestId']:name==='advance_development_upgrade'?['upgradeId','expectedVersion','stage','note','requestId']:['upgradeId','expectedVersion','outcome','summary','evidence','commitSha','branch','deploymentId','deploymentUrl','checks','requestId'];
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!fields.includes(k)))fail(400,'Unsupported upgrade fields.');
 if(typeof args.requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(args.requestId))fail(400,'Supply a stable upgrade requestId.');
 const hash=await fingerprint({name,args,actor}),prior=Object.hasOwn(root.upgradeOperations??{},args.requestId)?root.upgradeOperations[args.requestId]:null;
 if(prior){if(prior.fingerprint!==hash)fail(409,'Upgrade requestId was used for different data.');return {root,replayed:true,receipt:prior};}
 const next=structuredClone(root),config=root.reviewConfig,active=root.activeUpgrade;let receipt;
 const enabled=()=>{if(!config?.enabled||config.mode!=='upgrade')fail(403,'Automatic upgrades are paused or not authorized.');};
 const live=()=>{if(!active||active.id!==args.upgradeId)fail(404,'Upgrade lease not found.');if(active.version!==args.expectedVersion)fail(409,'Read the current upgrade version before updating.');};
 const currentPolicy=()=>{enabled();if(Date.parse(active.leaseExpiresAt)<=Date.parse(now))fail(409,'Upgrade lease expired. Do not publish.');if(config.version!==active.policyVersion)fail(409,'Automation settings changed during this upgrade. Stop and recheck authorization.');};
 if(name==='begin_development_upgrade'){
  enabled();const proposal=Object.hasOwn(root.items??{},args.proposalId)?root.items[args.proposalId]:null;
  if(!proposal||proposal.kind==='connection'||['done','archived','blocked'].includes(proposal.status))fail(400,'Choose an eligible tool/feature proposal from this account.');
  if(proposal.version!==args.expectedProposalVersion)fail(409,'Read the current proposal version before starting.');if(!sha(args.baseCommit))fail(400,'Supply the full base commit SHA.');
  if(active&&Date.parse(active.leaseExpiresAt)>Date.parse(now))fail(409,'Another upgrade holds the exclusive lease.');
  const day=dayKey(now),usage=structuredClone(root.upgradeUsage?.[day]??{starts:0,proposals:{}});
  if(usage.starts>=upgradePolicy.maxStartsPerDay)fail(429,'Daily upgrade-start limit reached.');if((usage.proposals[args.proposalId]??0)>=upgradePolicy.maxAttemptsPerProposalPerDay)fail(429,'This proposal reached its daily attempt limit.');
  if(active)next.upgradeRuns=[...(root.upgradeRuns??[]),{...active,outcome:'failed',summary:'Lease expired before completion.',evidence:'No successful publication was recorded.',finishedAt:now}].slice(-50);
  usage.starts++;usage.proposals[args.proposalId]=(usage.proposals[args.proposalId]??0)+1;next.upgradeUsage={...root.upgradeUsage,[day]:usage};
  next.activeUpgrade={id:'upgrade_'+args.requestId,proposalId:proposal.id,title:proposal.title,taskSummary:proposal.summary??'',proposalVersion:proposal.version,baseCommit:args.baseCommit,policyVersion:config.version,version:1,stage:'implementing',startedAt:now,updatedAt:now,leaseExpiresAt:new Date(Date.parse(now)+upgradePolicy.leaseMinutes*60000).toISOString(),reportedBy:actor,note:'Working in an isolated branch; production is unchanged.'};receipt={upgradeId:next.activeUpgrade.id,version:1};
 }else if(name==='advance_development_upgrade'){
  live();currentPolicy();if(!['implementing','testing','ready','publishing'].includes(args.stage))fail(400,'Choose a supported upgrade stage.');
  next.activeUpgrade={...active,stage:args.stage,note:text(args.note??'','Stage note',2000),updatedAt:now,version:active.version+1};receipt={upgradeId:active.id,version:next.activeUpgrade.version};
 }else if(name==='finish_development_upgrade'){
  live();if(!['published','ready','blocked','failed'].includes(args.outcome))fail(400,'Choose a supported upgrade outcome.');
  const summary=text(args.summary,'Summary',2000,true),evidence=text(args.evidence,'Evidence',4000,true),commitSha=text(args.commitSha??'','Commit SHA',40),branch=text(args.branch??'','Branch',160),deploymentId=text(args.deploymentId??'','Deployment ID',160),deploymentUrl=text(args.deploymentUrl??'','Deployment URL',500);
  if(commitSha&&!sha(commitSha))fail(400,'Commit must be a full SHA.');const checks=args.checks??[];
  if(!Array.isArray(checks)||checks.length>12||checks.some(c=>!c||Object.keys(c).some(k=>!['command','passed'].includes(k))||typeof c.command!=='string'||c.command.length>160||typeof c.passed!=='boolean'))fail(400,'Supply bounded command/check results.');
  if(['ready','published'].includes(args.outcome)){
   currentPolicy();if(!sha(commitSha)||!branch)fail(400,'A ready/published upgrade needs its commit and branch.');
   if(upgradePolicy.requiredChecks.some(command=>!checks.some(c=>c.command===command&&c.passed))||checks.some(c=>!c.passed))fail(400,'Required tests, build and site validation must pass.');
   const current=root.items?.[active.proposalId];if(!current||current.title!==active.title||(current.summary??'')!==active.taskSummary)fail(409,'The proposal scope changed during implementation. Reassess before publishing.');
  }
  if(args.outcome==='published'&&(!/^appgdep_[A-Za-z0-9]+$/.test(deploymentId)||deploymentUrl!=='https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site'))fail(400,'Publication requires the successful native deployment ID and this Site URL.');
  const run={...active,outcome:args.outcome,summary,evidence,commitSha,branch,deploymentId,deploymentUrl,checks,finishedAt:now,reportedBy:actor};next.upgradeRuns=[...(next.upgradeRuns??[]),run].slice(-50);next.activeUpgrade=null;receipt={upgradeId:active.id,outcome:args.outcome};
 }else fail(404,'Unknown upgrade operation.');
 next.upgradeOperations={...root.upgradeOperations,[args.requestId]:{fingerprint:hash,...receipt}};return {root:next,receipt:next.upgradeOperations[args.requestId],replayed:false};
}
