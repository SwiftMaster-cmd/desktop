import {upgradeSnapshot} from './development-upgrade.mjs';
import {AppError} from './item.mjs';
const fail=(s,m)=>{throw new AppError(s,m);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const text=(v,name,max,required=false)=>{if(typeof v!=='string'||v.length>max||required&&!v.trim())fail(400,`${name} must be ${required?'nonempty ':''}text up to ${max} characters.`);return v.trim();};
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(canonical(value)))))].map(v=>v.toString(16).padStart(2,'0')).join('');
export function reviewSnapshot(root,{now=new Date().toISOString(),limit=10}={}){
 if(!Number.isInteger(limit)||limit<1||limit>50)fail(400,'Review history limit must be 1–50.');
 const config={version:0,enabled:false,cadenceMinutes:60,automationId:null,updatedAt:null,mode:'review',...root.reviewConfig};
 const runs=(root.reviewRuns??[]).slice().reverse(),lastRun=runs[0]??null;
 const upgrade=upgradeSnapshot(root,{now});const reference=Math.max(0,...[lastRun?.recordedAt,upgrade.lastRun?.finishedAt,upgrade.active?.updatedAt,config.updatedAt].filter(Boolean).map(Date.parse));
 const overdue=Boolean(config.enabled&&config.automationId&&reference&&Date.parse(now)-reference>config.cadenceMinutes*120000+600000);
 return {config,upgrade,lastRun,runs:runs.slice(0,limit),totalRetained:runs.length,checkedAt:now,overdue,state:!config.automationId?'not-linked':!config.enabled?'paused':upgrade.expired?'attention':upgrade.active?'working':overdue?'overdue':['failed','blocked'].includes(upgrade.lastRun?.outcome)||['failed','blocked'].includes(lastRun?.outcome)?'attention':lastRun||upgrade.lastRun?'scheduled':'waiting',executionNotice:'Local Codex automation. Keep the computer and app running. Reports and leases are saved evidence, not a live process signal. Pause blocks new claims and publication; it does not forcibly terminate an already-running Codex turn.'};
}
export async function applyReviewMutation(root,name,args,{actor='assistant',now=new Date().toISOString()}={}){
 const allowed=name==='configure_development_review'?['expectedVersion','enabled','cadenceMinutes','automationId','mode','authorizationNote','requestId']:['outcome','summary','evidence','proposalIds','observedCommit','requestId'];
 if(!object(args)||Object.keys(args).some(k=>!allowed.includes(k)))fail(400,'Unsupported review fields.');
 if(typeof args.requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(args.requestId))fail(400,'Supply a stable 16–80 character requestId.');
 const fingerprint=await hash({name,args,actor}),receipt=Object.hasOwn(root.reviewOperations??{},args.requestId)?root.reviewOperations[args.requestId]:null;
 if(receipt){if(receipt.fingerprint!==fingerprint)fail(409,'This review requestId was used for different data.');return {root,replayed:true,receipt};}
 const next=structuredClone(root);let result;
 if(name==='configure_development_review'){
  const old=reviewSnapshot(root).config;
  if(args.expectedVersion!==old.version)fail(409,'Review settings changed. Refresh before saving.');
  if(typeof args.enabled!=='boolean')fail(400,'Specify whether reviews are enabled.');
  const cadence=args.cadenceMinutes??old.cadenceMinutes;if(![60,120,240,1440].includes(cadence))fail(400,'Choose an hourly, two-hourly, four-hourly or daily review cadence.');
  const automationId=args.automationId===undefined?old.automationId:args.automationId===null?null:text(args.automationId,'Automation ID',160,true);
  if(automationId&&!/^[A-Za-z0-9_.:-]+$/.test(automationId))fail(400,'Use the saved Codex automation ID.');
  if(args.enabled&&!automationId)fail(400,'Link a saved Codex automation before enabling reviews.');
  const mode=args.mode??old.mode;if(!['review','upgrade'].includes(mode))fail(400,'Choose review or upgrade mode.');
  if(mode!==old.mode&&actor!=='user')fail(403,'Only the owner can change upgrade authorization in the website.');
  const note=args.authorizationNote===undefined?old.authorizationNote??'':text(args.authorizationNote,'Authorization note',1000,mode==='upgrade');
  if(mode==='upgrade'&&old.mode!=='upgrade'&&!note)fail(400,'Record the owner’s explicit upgrade authorization.');
  next.reviewConfig={...old,mode,authorizationNote:note,...(mode!==old.mode?{authorizedAt:now}:{}),enabled:args.enabled,cadenceMinutes:cadence,automationId,version:old.version+1,updatedAt:now,updatedBy:actor};result={configurationVersion:next.reviewConfig.version};
 }else if(name==='record_development_review'){
  if(!reviewSnapshot(root).config.enabled)fail(409,'Reviews are paused or not configured. No review result was saved.');
  if(!['no-change','updated','blocked','failed'].includes(args.outcome))fail(400,'Choose a supported review outcome.');
  const summary=text(args.summary,'Summary',2000,true),evidence=text(args.evidence,'Evidence',4000,true),observedCommit=text(args.observedCommit??'','Observed commit',64);
  if(observedCommit&&!/^[a-f0-9]{40,64}$/.test(observedCommit))fail(400,'Observed commit must be a full hexadecimal commit SHA.');
  const ids=args.proposalIds??[];if(!Array.isArray(ids)||ids.length>20||ids.some(id=>typeof id!=='string'||!Object.hasOwn(root.items??{},id)))fail(400,'Link up to 20 proposals from this account.');
  if(args.outcome==='no-change'&&ids.length)fail(400,'A no-change review must not claim changed proposals.');
  const run={id:'review_'+args.requestId,outcome:args.outcome,summary,evidence,proposalIds:[...new Set(ids)],observedCommit,recordedAt:now,reportedBy:actor};
  next.reviewRuns=[...(root.reviewRuns??[]),run].slice(-50);result={runId:run.id};
 }else fail(404,'Unknown review mutation.');
 next.reviewOperations={...root.reviewOperations,[args.requestId]:{fingerprint,...result}};return {root:next,replayed:false,receipt:next.reviewOperations[args.requestId]};
}
