import {AppError} from './item.mjs';
import {sharedInboxPage,inboxModules} from './shared-inbox.mjs';

export const reviewScopes=['context','all-observed'];
export const allObservedReviews=args=>args.includeReview===true&&args.reviewScope==='all-observed';
export const reviewReferenceModule=reference=>/^(insight|intelligence):/.test(reference)?'intelligence':reference.split(':')[0];
export function validateReviewRequest(value,{reviewScope,sinceCursor}={}){
 if(value!==undefined&&typeof value!=='boolean')throw new AppError(400,'includeReview must be a boolean. Omit it for existing briefing behavior.');
 if(reviewScope!==undefined){if(!reviewScopes.includes(reviewScope))throw new AppError(400,'Use reviewScope context or all-observed.');if(value!==true||sinceCursor===undefined)throw new AppError(400,'reviewScope requires includeReview=true and sinceCursor.');}
}
const guidance=mode=>['vent','rest','entertain'].includes(mode)?'Background awareness only: do not prompt a review or turn venting, rest or enjoyment into assignments.':'Review references are optional background awareness, not required work.';
function compact(inbox,args,scope){
 const records=inbox.records.map(r=>{const {reference,version,title,sourceModule,originatingModule,reasons,reviewStatus,knowledgeType,confidence,userLocked,updatedAt,freshness,relatedReferences,expectedSourceVersions,readAction,historyAction,relevance}=r;return {reference,version,title,sourceModule,originatingModule,reasons,reviewStatus,knowledgeType,confidence,userLocked,updatedAt,freshness,relatedReferences,expectedSourceVersions,readAction,historyAction,...(relevance?{relevance}:{})};});
 return {scope,status:inbox.status,records,returned:records.length,matchingCount:inbox.total,knownMatchingCount:inbox.knownMatchingCount,sourceVersions:Object.fromEntries(records.map(r=>[r.reference,r.version])),coverage:inbox.coverage,mandatoryReview:false,reviewActionsAvailable:false,guidance:guidance(args.mode),notice:'Review metadata stays separate from confirmed context. A pending or stale item is not automatically true or false. Read the full current source before edits; preserve user corrections, locks and uncertainty. Nothing is approved, assigned or saved by this read.'};
}
export async function snapshotReviewBriefing(args,readInbox){
 validateReviewRequest(args.includeReview,args);if(!args.includeReview)return null;
 const input={limit:Math.min(10,args.maxRecords??30),...(args.focus?.trim()?{focus:args.focus}:{} )};let inbox;
 try{inbox=await readInbox(input);}catch{inbox={status:'unavailable',records:[],total:null,knownMatchingCount:0,nextCursor:null,hasMore:null,coverage:inboxModules.map(source=>({source,status:'unavailable',inspected:null,matching:null,notice:'Review source could not be read. Do not assume it is empty.'}))};}
 return {...compact(inbox,args,'shared-inbox-snapshot'),pagination:{kind:'shared-inbox-snapshot',nextCursor:inbox.nextCursor,hasMore:inbox.hasMore,continuationAction:inbox.nextCursor?{name:'get_shared_inbox',arguments:{...input,cursor:inbox.nextCursor}}:null,retryAction:{name:'get_shared_inbox',arguments:input}}};
}
export function unavailableChangedReviews(args){
 return {...compact({status:'unavailable',records:[],total:null,knownMatchingCount:0,coverage:inboxModules.map(source=>({source,status:'not-requested',inspected:0,matching:0}))},args,'changed-record-identities-only'),supportedChangedModules:allObservedReviews(args)?[...inboxModules]:['livingContext','foundations'],unobservedReviewModules:allObservedReviews(args)?[]:['intelligence'],changedIdentities:[],pagination:{kind:'parent-event-cursor',nextCursor:args.sinceCursor,hasMore:null,continuationAction:{name:'get_context',arguments:{...args}}},coverageNotice:'Observed change history is unavailable; affected review identities are unknown. No review source was assumed empty or read separately.'};
}
export async function changedReviewBriefing(sources,changes,args,{scope,incremental}){
 const all=allObservedReviews(args),supported=all?[...inboxModules]:['livingContext','foundations'],selected=changes.filter(c=>supported.includes(reviewReferenceModule(c.reference))),modules=[...new Set(selected.map(c=>reviewReferenceModule(c.reference)))];let inbox;
 if(!modules.length)inbox={status:'available',records:[],total:0,knownMatchingCount:0,coverage:inboxModules.map(source=>({source,status:'not-requested',inspected:0,matching:0}))};
 else {
  const inputs=modules.map(module=>{const source=sources.find(s=>s.module===module);return {module,error:!source||!!source.unavailable,records:Object.fromEntries((source?.records??[]).map(row=>[row.id,row.record]))};});
  inbox=await sharedInboxPage(inputs,{modules,limit:args.maxRecords??30,...(args.focus?.trim()?{focus:args.focus}:{})},{scope});
 }
 const result=compact(inbox,args,'changed-record-identities-only');
 result.coverage=result.coverage.map(c=>({...c,scope:'selected-change-identities',requestedReferences:selected.filter(r=>reviewReferenceModule(r.reference)===c.source).map(r=>r.reference)}));
 return {...result,supportedChangedModules:supported,unobservedReviewModules:all?[]:['intelligence'],changedIdentities:selected.map(c=>({reference:c.reference,currentVersion:c.currentVersion,readStatus:c.status==='unavailable'?'unavailable':c.status==='missing'?'missing':'read'})),pagination:{kind:'parent-event-cursor',nextCursor:incremental.nextCursor,hasMore:incremental.hasMore,continuationAction:{name:'get_context',arguments:{...args,sinceCursor:incremental.nextCursor}}},coverageNotice:all?'Only already-read observed Living Context, Foundation and Intelligence/Radar identities are inspected. This is not a complete Inbox or continuous change feed; use get_shared_inbox for the full queue. Continue the exact parent cursor with the same reviewScope.':'Only already-read changed Living Context/Foundation identities are inspected. Other pending reviews and Intelligence changes are not covered. Continue the parent event cursor; no subset Shared Inbox cursor is exposed. Use get_shared_inbox for the complete review queue.'};
}
