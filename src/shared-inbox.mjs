import {topicRelevance,publicRelevance} from './recall.mjs';
import {AppError} from './item.mjs';
import {contextReviewReasons,validId} from './living-context.mjs';
export const inboxModules=['livingContext','foundations','intelligence'];
export const inboxReasons=['needs-review','disputed','review-due','expired'];
const fail=(status,message)=>{throw new AppError(status,message);};
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const clip=(value,max=1200)=>typeof value==='string'?value.slice(0,max):'';
const first=(...values)=>values.find(v=>typeof v==='string'&&v.trim())??'';
const due=(value,now)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&Date.parse(value)<=Date.parse(now);
const sourceRef=value=>typeof value==='string'&&/^(livingContext|foundations|notes|contacts|harvest|calendar|reminders):[A-Za-z0-9_-]{1,128}$/.test(value);
function cursorValue(value){
 if(value===undefined)return null;
 if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,240}$/.test(value))fail(400,'Use the exact Shared Inbox nextCursor or omit cursor to restart.');
 try{const r=JSON.parse(atob(value.replace(/-/g,'+').replace(/_/g,'/')));if(!object(r)||Object.keys(r).sort().join(',')!=='offset,snapshot'||!Number.isSafeInteger(r.offset)||r.offset<1||r.offset>3000||! /^[a-f0-9]{64}$/.test(r.snapshot))throw Error();return r;}catch{fail(400,'Use the exact Shared Inbox nextCursor or omit cursor to restart.');}
}
export function inboxArguments(args={}){
 if(!object(args)||Object.keys(args).some(k=>!['modules','reasons','query','focus','limit','cursor'].includes(k)))fail(400,'Use supported Shared Inbox filters.');
 const list=(value,allowed,name)=>{if(value===undefined)return [];if(!Array.isArray(value)||!value.length||value.length>allowed.length||value.some(v=>!allowed.includes(v)))fail(400,'Choose supported Shared Inbox '+name+'.');return [...new Set(value)].sort();};
 const modules=args.modules===undefined?[...inboxModules].sort():list(args.modules,inboxModules,'modules'),reasons=list(args.reasons,inboxReasons,'reasons'),query=args.query===undefined?'':args.query,limit=args.limit===undefined?30:args.limit,focus=args.focus===undefined?'':args.focus;
 if(typeof focus!=='string'||focus.length>2000)fail(400,'Use a Shared Inbox focus up to 2000 characters.');
 if(typeof query!=='string'||query.length>500||!Number.isSafeInteger(limit)||limit<1||limit>100)fail(400,'Use a Shared Inbox query up to 500 characters and limit 1–100.');
 return {modules,reasons,query:query.trim().toLowerCase(),focus:focus.trim().normalize('NFKC').toLowerCase(),limit,cursor:cursorValue(args.cursor)};
}
function reviewReasons(module,r,now){
 if(module==='livingContext')return contextReviewReasons(r,now);
 if(r.archived||['retired','archived','dismissed','resolved','expired','superseded'].includes(r.status))return [];
 if(module==='intelligence'&&(!['active','exploring'].includes(r.status)||typeof r.snooze_until==='string'&&Date.parse(r.snooze_until)>Date.parse(now)))return [];
 const state=r.reviewStatus??r.review_status;
 return [...(['needs-review','unconfirmed'].includes(state)?['needs-review']:[]),...(state==='disputed'?['disputed']:[]),...(due(r.reviewAfter??r.review_after,now)?['review-due']:[]),...(due(r.expiresAt??r.expires_at,now)?['expired']:[])];
}
function project(module,id,r,reasons,now){
 const reference=(module==='intelligence'?'insight':module)+':'+id,updatedAt=clip(r.updatedAt??r.updated_at,100)||null;
 const version=['number','string'].includes(typeof r.version)?r.version:updatedAt;
 const refs=module==='livingContext'?(Array.isArray(r.relatedRecords)?r.relatedRecords:[]).filter(object).map(l=>l.module+':'+l.recordId):module==='intelligence'?(Array.isArray(r.source_record_ids)?r.source_record_ids:[]):[...(r.noteId?['notes:'+r.noteId]:[]),...(r.contactId?['contacts:'+r.contactId]:[]),...(r.relatedId?['foundations:'+r.relatedId]:[])];
 const relatedReferences=[...new Set(refs.filter(sourceRef))].slice(0,30),expectedSourceVersions=Object.fromEntries(relatedReferences.filter(ref=>['number','string'].includes(typeof r.source_versions?.[ref])).map(ref=>[ref,r.source_versions[ref]]));
 const historyAction=module==='livingContext'?{name:'get_context_history',arguments:{recordId:id}}:module==='foundations'?{name:'get_foundation_history',arguments:{id}}:{name:'get_insight_history',arguments:{id}};
 return {id:reference,reference,sourceModule:module,originatingModule:module==='intelligence'&&r.category==='discovery'?'radar':module,sourceRecordId:id,version,inboxStatus:'pending-review',sourceStatus:clip(r.status,64)||null,title:clip(first(r.title,r.displayName),160),summary:clip(first(r.summary,r.currentInterpretation,r.text,r.details,r.content)),reasons,reviewStatus:clip(r.reviewStatus??r.review_status,64)||null,knowledgeType:clip(r.knowledgeType??r.knowledge_type,80)||'personal-foundation',confidence:clip(r.confidence,40)||null,importance:clip(r.importance??r.priority,40)||null,userLocked:r.userLocked===true,updatedAt,source:object(r.source)?{type:clip(r.source.type,80),reference:clip(r.source.reference,1000),observedAt:clip(r.source.observedAt,100)||null}:null,provenance:module==='foundations'?{origin:clip(r.origin,80)||null,sourceId:clip(r.sourceId,128)||null,sourceVerification:clip(r.sourceVerification,1000)}:null,relatedReferences,expectedSourceVersions,feedback:object(r.user_feedback)?{value:clip(r.user_feedback.value,80),at:clip(r.user_feedback.at,100)}:null,freshness:{checkedAt:now,sourceUpdatedAt:updatedAt,lastConfirmedAt:clip(r.lastConfirmedAt,100)||null,reviewAfter:clip(r.reviewAfter??r.review_after,100)||null,expiresAt:clip(r.expiresAt??r.expires_at,100)||null,dependenciesVerified:false},readAction:{name:'get_desktop_record',arguments:{reference}},historyAction};
}
export async function sharedInboxPage(sources,args={}, {scope,now=new Date().toISOString()}={}){
 const options=inboxArguments(args);if(typeof scope!=='string'||!scope)fail(401,'A linked account is required for Shared Inbox.');
 const rows=[],coverage=[],scores=new Map();
 for(const module of inboxModules){
  if(!options.modules.includes(module)){coverage.push({source:module,status:'not-requested',inspected:0,matching:0});continue;}
  const source=sources.find(s=>s.module===module),container=source?.records??{};const entries=object(container)||Array.isArray(container)?Object.entries(container).filter(([,r])=>r!=null):[];
  if(!source||source.error||!object(container)&&!Array.isArray(container)||entries.length>1000||entries.some(([id,r])=>!validId(id)||!object(r))){coverage.push({source:module,status:'unavailable',inspected:null,matching:null,notice:'This review source could not be read within its supported format/capacity. Do not assume it is empty.'});continue;}
  const selected=[];for(const [id,record]of entries){const reasons=reviewReasons(module,record,now);if(!reasons.length||options.reasons.length&&!options.reasons.some(reason=>reasons.includes(reason)))continue;if(options.query&&![record.title,record.summary,record.currentInterpretation,record.text,record.details,record.content].filter(v=>typeof v==='string').join(' ').toLowerCase().includes(options.query))continue;const match=options.focus?topicRelevance(record,options.focus):null;if(match&&match.score===0)continue;const item=project(module,id,record,reasons,now);if(match){item.relevance=publicRelevance(match);scores.set(item.reference,match.score);}selected.push(item);}rows.push(...selected);coverage.push({source:module,status:entries.length?'available':'empty',inspected:entries.length,matching:selected.length});
 }
 rows.sort((a,b)=>(scores.get(b.reference)??0)-(scores.get(a.reference)??0)||String(b.updatedAt??'').localeCompare(String(a.updatedAt??''))||a.reference.localeCompare(b.reference));
 if(options.focus)rows.forEach((r,i)=>{r.relevance.rank=i+1;});
 const failed=coverage.filter(c=>c.status==='unavailable').length,partial=failed>0;
 let snapshot=null,nextCursor=args.cursor??null,records=[];
 if(!partial){
  const material={scope,modules:options.modules,reasons:options.reasons,query:options.query,...(options.focus?{focus:options.focus}:{}),records:rows.map(({freshness,...r})=>({...r,freshness:{...freshness,checkedAt:undefined}}))};
  snapshot=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(material)))),v=>v.toString(16).padStart(2,'0')).join('');
  if(options.cursor&&(options.cursor.snapshot!==snapshot||options.cursor.offset>=rows.length))fail(409,'Shared Inbox sources, filters or account changed. Restart without cursor; no review state was changed.');
  const offset=options.cursor?.offset??0;records=rows.slice(offset,offset+options.limit);nextCursor=offset+records.length<rows.length?btoa(JSON.stringify({offset:offset+records.length,snapshot})).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''):null;
 }else if(!options.cursor)records=rows.slice(0,options.limit);
 return {asOf:now,status:failed===options.modules.length?'unavailable':partial?'partial':'available',scope:'read-only federation of existing source review states',records,returned:records.length,total:partial?null:rows.length,knownMatchingCount:rows.length,coverage,nextCursor,hasMore:partial?null:nextCursor!==null,snapshot,filters:{modules:options.modules,reasons:options.reasons,query:options.query,...(options.focus?{focus:options.focus}:{})},reviewActionsAvailable:false,notice:partial?'A source is unavailable. No continuation checkpoint advanced. Retry the same cursor (or omit it for the first page); missing coverage is not an empty queue.':'Items remain authoritative in their original modules. Reading does not approve, dismiss, defer or create anything. Read the full current record before editing; only the user may confirm personal interpretations. Freshness describes stored dates, not verified dependency truth. No mandatory review, tasks or notifications are created.'};
}
