import {AppError} from './item.mjs';
const fail=(status,message)=>{throw new AppError(status,message);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const own=(value,key)=>object(value)&&Object.hasOwn(value,key);
const iso=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value));
const timestamp=value=>iso(value)?new Date(value).toISOString():null;
const text=(value,max)=>typeof value==='string'?value.slice(0,max):null;
export function timelineFilters(args={}){
 if(!object(args)||Object.keys(args).some(k=>!['timeframe','recordTypes','categories','query','includeArchived','limit','cursor','sourceReference','observedFrom','observedUntil','operationRequestId'].includes(k)))fail(400,'Use supported Timeline filters; account scope is determined by sign-in.');
 const limit=args.limit===undefined?50:args.limit;if(!Number.isSafeInteger(limit)||limit<1||limit>100||args.cursor!==undefined&&(typeof args.cursor!=='string'||!/^\d{1,12}$/.test(args.cursor)))fail(400,'Use Timeline limit 1–100 and the exact numeric cursor.');
 if(args.sourceReference!==undefined&&(typeof args.sourceReference!=='string'||!args.sourceReference.trim()||args.sourceReference.length>1000))fail(400,'Use a nonempty sourceReference up to 1000 characters.');
 for(const key of ['observedFrom','observedUntil'])if(args[key]!==undefined&&!iso(args[key]))fail(400,'Use an ISO '+key+' timestamp with a timezone.');
 if(args.observedFrom&&args.observedUntil&&Date.parse(args.observedFrom)>Date.parse(args.observedUntil))fail(400,'observedUntil must not precede observedFrom.');
 if(args.operationRequestId!==undefined&&(typeof args.operationRequestId!=='string'||! /^[A-Za-z0-9_-]{20,80}$/.test(args.operationRequestId)))fail(400,'Use the original 20–80 character operationRequestId.');
 return {sourceReference:args.sourceReference?.trim(),observedFrom:args.observedFrom?new Date(args.observedFrom).toISOString():undefined,observedUntil:args.observedUntil?new Date(args.observedUntil).toISOString():undefined,operationRequestId:args.operationRequestId};
}
export function contextOperationReceipt(root,requestId){
 if(!own(root.operations,requestId))return {status:'not-found',requestId,originatingAction:null,records:[],notice:'No receipt was found in this account. This does not prove failure or permit a different retry payload; use the original request and idempotency key when retrying.'};
 const receipt=root.operations[requestId];
 if(!object(receipt)||!Array.isArray(receipt.recordIds)||receipt.recordIds.length<1||receipt.recordIds.length>20||receipt.recordIds.some(id=>typeof id!=='string'||! /^[A-Za-z0-9_-]{1,128}$/.test(id))||!Array.isArray(receipt.versions)||receipt.versions.length!==receipt.recordIds.length||receipt.versions.some(v=>!Number.isSafeInteger(v)||v<0))fail(503,'The saved operation receipt is malformed. Do not assume the capture failed or retry with a new key; inspect the original request and source history.');
 const records=receipt.recordIds.map((id,index)=>{
  const exists=own(root.records,id),current=exists&&object(root.records[id])?root.records[id]:null,version=receipt.versions[index],history=root.revisions?.[id]?.[String(version)],original=object(history)&&history.version===version?history:null;
  return {operationIndex:index,reference:'livingContext:'+id,committedVersion:version,committedAt:timestamp(original?.updatedAt),committedSource:original?.source?{type:text(original.source.type,80),reference:text(original.source.reference,1000),observedAt:timestamp(original.source.observedAt)}:null,historyState:original?'available':'unavailable',currentState:current?'available':exists?'unavailable':'missing',currentVersion:Number.isSafeInteger(current?.version)?current.version:null,currentStatus:text(current?.status,40),userLocked:current?current.userLocked===true:null,...(current?{readAction:{name:'get_context_record',arguments:{recordId:id}}}:{}),...(original?{historyAction:{name:'get_context_history',arguments:{recordId:id}}}:{})};
 });
 return {status:'recorded',requestId,originatingAction:null,records,notice:'This existing context-operation receipt records committed identities and versions, not the originating action, conversation identity or unchanged current content. Missing records/history remain explicit. No request fingerprint, source excerpt or content is included.'};
}

export function sourceObservationMatches(record,filters){const observed=record.source?.observedAt;if(!iso(observed))return false;const value=Date.parse(observed);return (!filters.observedFrom||value>=Date.parse(filters.observedFrom))&&(!filters.observedUntil||value<=Date.parse(filters.observedUntil));}
