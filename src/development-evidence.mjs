const SITE_ORIGIN='https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site';
const text=value=>typeof value==='string'?value:'';
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;
const positive=value=>Number.isFinite(value)&&value>=0?value:null;

export function safeDeploymentURL(value){
 try{const url=new URL(value);return url.origin===SITE_ORIGIN&&url.pathname==='/'&&!url.search&&!url.hash&&!url.username&&!url.password?url.href:null;}catch{return null;}
}

function describeRun(run,requiredChecks,checkedAt,active=false){
 const startedAt=timestamp(run.startedAt),finishedAt=timestamp(run.finishedAt),leaseExpiresAt=timestamp(run.leaseExpiresAt);
 const end=active?checkedAt:finishedAt;
 const elapsedMs=startedAt&&end&&Date.parse(end)>=Date.parse(startedAt)?Date.parse(end)-Date.parse(startedAt):null;
 const checks=Array.isArray(run.checks)?run.checks.filter(check=>check&&typeof check.command==='string'&&typeof check.passed==='boolean').map(check=>({command:check.command,passed:check.passed})):[];
 const required=requiredChecks.map(command=>({command,status:checks.some(check=>check.command===command&&!check.passed)?'failed':checks.some(check=>check.command===command&&check.passed)?'passed':'not-reported'}));
 const commitSha=/^[a-f0-9]{40}$/.test(run.commitSha??'')?run.commitSha:null;
 const deploymentId=/^appgdep_[A-Za-z0-9]+$/.test(run.deploymentId??'')?run.deploymentId:null;
 const deploymentUrl=safeDeploymentURL(run.deploymentUrl);
 const missing=[];
 if(!active){if(!commitSha)missing.push('Source commit');if(!text(run.branch))missing.push('Source branch');if(!requiredChecks.length)missing.push('Required-check definition');for(const check of required)if(check.status!=='passed')missing.push(check.command+' ('+check.status+')');if(checks.some(check=>!check.passed)&&!required.some(check=>check.status==='failed'))missing.push('Additional failed check');if(run.outcome==='published'){if(!deploymentId)missing.push('Deployment ID');if(!deploymentUrl)missing.push('Published Site URL');}}
 return {
  id:text(run.id),proposalId:text(run.proposalId),proposalVersion:Number.isInteger(run.proposalVersion)?run.proposalVersion:null,
  title:text(run.title)||'Untitled upgrade',taskSummary:text(run.taskSummary),outcome:active?'active':text(run.outcome)||'unknown',stage:text(run.stage),
  summary:text(run.summary)||text(run.note),evidence:text(run.evidence),reportedBy:text(run.reportedBy)||'Unknown',
  startedAt,finishedAt,updatedAt:timestamp(run.updatedAt),leaseExpiresAt,elapsedMs,
  leaseExpired:active&&leaseExpiresAt&&checkedAt?Date.parse(leaseExpiresAt)<=Date.parse(checkedAt):null,
  baseCommit:/^[a-f0-9]{40}$/.test(run.baseCommit??'')?run.baseCommit:null,commitSha,branch:text(run.branch),
  policyVersion:Number.isInteger(run.policyVersion)?run.policyVersion:null,version:Number.isInteger(run.version)?run.version:null,
  deploymentId,deploymentUrl,checks,requiredChecks:required,missingEvidence:missing,
  evidenceStatus:active?'In progress':missing.length?'Incomplete receipt':'Receipt fields present'
 };
}

export function developmentEvidence(review={}){
 const upgrade=review.upgrade??{},policy=upgrade.policy??{},checkedAt=timestamp(review.checkedAt);
 const requiredChecks=Array.isArray(policy.requiredChecks)?[...new Set(policy.requiredChecks.filter(command=>typeof command==='string'))]:[];
 const runs=Array.isArray(upgrade.runs)?upgrade.runs:[];
 return {
  checkedAt,gate:!review.config?.automationId?'Not linked':!review.config.enabled?'Paused':review.config.mode==='upgrade'?'Automatic upgrades enabled':'Review mode',
  startsToday:positive(upgrade.startsToday),maxStartsPerDay:positive(policy.maxStartsPerDay),taskMinutes:positive(policy.taskMinutes),leaseMinutes:positive(policy.leaseMinutes),
  active:upgrade.active?describeRun(upgrade.active,requiredChecks,checkedAt,true):null,
  runs:runs.map(run=>describeRun(run,requiredChecks,checkedAt)),
  disclosure:'Saved account-authenticated reports describe what the agent reported. They are not independent deployment verification or a live process signal. Recorded spans include waiting time; they are not measured CPU runtime or cost.'
 };
}

export function formatRecordedSpan(milliseconds){
 if(!Number.isFinite(milliseconds)||milliseconds<0)return 'Not available';
 const seconds=Math.floor(milliseconds/1000),minutes=Math.floor(seconds/60),hours=Math.floor(minutes/60);
 return hours?`${hours}h ${minutes%60}m`:minutes?`${minutes}m ${seconds%60}s`:`${seconds}s`;
}
