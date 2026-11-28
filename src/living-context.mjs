import {timelineFilters,contextOperationReceipt,sourceObservationMatches} from './capture-retrieval.mjs';
import {normalizeArchive} from './firebase-json.mjs';
import {AppError} from './item.mjs';
export const categories=['circumstances','priorities','responsibilities','relationships','employment','finances','ambitions','challenges','decisions','preferences','patterns','development','projects','openLoops'];
export const statuses=['active','dormant','resolved','superseded','archived'];
const fail=(message,status=400)=>{throw new AppError(status,message);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
export const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const text=(v,max,required=false)=>{if(typeof v!=='string'||v.length>max||required&&!v.trim())fail('Invalid text field (maximum '+max+' characters).');return v.trim();};
const choice=(v,values)=>{if(!values.includes(v))fail('Choose one of: '+values.join(', '));return v;};
const date=v=>{if(v===null||v==='')return null;if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(v)||!Number.isFinite(Date.parse(v)))fail('Use an ISO date with a timezone.');return new Date(v).toISOString();};
export const recordFields={environmentId:{type:['string','null']},environmentRole:{type:'string',maxLength:160},environmentKind:{type:'string',enum:['work','home','school','community','online','other']},placeLabel:{type:'string',maxLength:300},timeframe:{type:'string',enum:['past','present','future']},recordType:{type:'string',enum:['experience','circumstance','conversation','decision','milestone','intention','idea','reflection','environment','membership','association']},occurredAt:{type:['string','null']},validFrom:{type:['string','null']},validUntil:{type:['string','null']},targetAt:{type:['string','null']},dateLabel:{type:'string',maxLength:160},commitment:{type:'string',enum:['idea','intention','commitment']},category:{type:'string',enum:categories},title:{type:'string',minLength:1,maxLength:160},summary:{type:'string',maxLength:2000},details:{type:'string',maxLength:10000},importance:{type:'string',enum:['low','medium','high','critical']},confidence:{type:'string',enum:['low','medium','high']},knowledgeType:{type:'string',enum:['user-statement','observation','inference','hypothesis']},status:{type:'string',enum:statuses},source:{type:'object',properties:{type:{type:'string',enum:['conversation','user-entry','desktop-record','connected-provider','assistant-analysis']},reference:{type:['string','null'],maxLength:1000},excerpt:{type:['string','null'],maxLength:4000},observedAt:{type:['string','null']}},required:['type'],additionalProperties:false},relatedRecords:{type:'array',maxItems:30,items:{type:'object',properties:{module:{type:'string',enum:['livingContext','foundations','notes','contacts','calendar','reminders','harvest']},recordId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'},relationship:{type:'string',minLength:1,maxLength:160}},required:['module','recordId','relationship'],additionalProperties:false}},tags:{type:'array',maxItems:20,items:{type:'string',maxLength:60}},reviewAfter:{type:['string','null']},expiresAt:{type:['string','null']},supersededBy:{type:['string','null']}};
export function normalizeContext(input,{user=false}={}){
 if(!object(input))fail('Provide a record object.');const allowed=[...Object.keys(recordFields),...(user?['reviewStatus','userLocked']:[])];for(const k of Object.keys(input))if(!allowed.includes(k))fail('Unsupported context field: '+k);
 const out={};for(const [k,v]of Object.entries(input)){
 if(['title','summary','details'].includes(k))out[k]=text(v,{title:160,summary:2000,details:10000}[k],k==='title');
 else if(['category','importance','confidence','knowledgeType','status','timeframe','recordType','commitment','environmentKind'].includes(k))out[k]=choice(v,recordFields[k].enum);
 else if(k==='reviewStatus')out[k]=choice(v,['not-required','needs-review','reviewed','disputed']);
 else if(k==='environmentId'){if(v!==null&&!validId(v))fail('Invalid environment ID.');out[k]=v;}
 else if(['environmentRole','placeLabel'].includes(k))out[k]=text(v,k==='placeLabel'?300:160);
 else if(k==='dateLabel')out[k]=text(v,160);
 else if(k==='userLocked'){if(typeof v!=='boolean')fail('userLocked must be boolean.');out[k]=v;}
 else if(['reviewAfter','expiresAt','occurredAt','validFrom','validUntil','targetAt'].includes(k))out[k]=date(v);
 else if(k==='supersededBy'){if(v!==null&&!validId(v))fail('Invalid superseding record ID.');out[k]=v;}
 else if(k==='tags'){if(!Array.isArray(v)||v.length>20)fail('Provide up to 20 tags.');out[k]=[...new Set(v.map(t=>text(t,60,true)))];}
 else if(k==='source'){if(!object(v)||Object.keys(v).some(k=>!['type','reference','excerpt','observedAt'].includes(k)))fail('Invalid provenance.');out[k]={type:choice(v.type,recordFields.source.properties.type.enum),reference:v.reference==null?null:text(v.reference,1000),excerpt:v.excerpt==null?null:text(v.excerpt,4000),observedAt:v.observedAt==null?null:date(v.observedAt)};}
 else if(k==='relatedRecords'){if(!Array.isArray(v)||v.length>30)fail('Provide up to 30 related records.');out[k]=v.map(r=>{if(!object(r)||Object.keys(r).some(k=>!['module','recordId','relationship'].includes(k))||!validId(r.recordId))fail('Invalid related record.');return {module:choice(r.module,recordFields.relatedRecords.items.properties.module.enum),recordId:r.recordId,relationship:text(r.relationship,160,true)};});}
 }return out;
}
const days={circumstances:7,priorities:14,relationships:30,projects:14,preferences:90};
export function mutateContext(root,operation,{uid,actor='chatgpt',now=new Date().toISOString()}={}){
 const next=structuredClone(normalizeArchive(root));next.records??={};next.revisions??={};next.changes??={};const user=actor==='user';const get=id=>{if(!validId(id)||!Object.hasOwn(next.records,id))fail('Context record not found.',404);return next.records[id];};
 const save=(id,changes,version,reason,creating=false)=>{
 const old=creating?null:get(id);if(old){if(!Number.isSafeInteger(version)||old.version!==version)fail('Context changed. Read the latest version before saving.',409);if(!user&&old.userLocked)fail('This record is user-locked. Ask the user to correct or unlock it.',403);}
 const clean=normalizeContext(changes,{user});const meaningful=Object.keys(clean).some(k=>['category','title','summary','details','source','knowledgeType','timeframe','recordType','occurredAt','validFrom','validUntil','targetAt','dateLabel','commitment','environmentId','environmentRole'].includes(k)&&JSON.stringify(clean[k])!==JSON.stringify(old?.[k]));
 const record={category:'circumstances',summary:'',details:'',importance:'medium',confidence:'medium',knowledgeType:'observation',status:'active',tags:[],relatedRecords:[],userLocked:false,reviewStatus:'needs-review',...old,...clean,id,userId:uid,createdAt:old?.createdAt??now,createdBy:old?.createdBy??actor,updatedAt:now,updatedBy:actor,version:(old?.version??0)+1};
 if(record.validFrom&&record.validUntil&&record.validUntil<record.validFrom)fail('Valid-until must not precede valid-from.');
 if(record.environmentId){const environment=get(record.environmentId);if(environment.recordType!=='environment'||environment.id===id)fail('Choose an existing environment in this account.');if(environment.status==='archived'&&!old?.environmentId)fail('Restore this environment before linking new records.');}
 if(record.recordType==='membership'){if(!record.environmentId||(record.relatedRecords??[]).filter(l=>l.module==='contacts').length!==1)fail('A membership needs one environment and one contact.');const person=record.relatedRecords.find(l=>l.module==='contacts').recordId;const duplicate=Object.values(next.records).find(r=>r.id!==id&&r.recordType==='membership'&&r.environmentId===record.environmentId&&r.status==='active'&&record.status==='active'&&r.relatedRecords?.some(l=>l.module==='contacts'&&l.recordId===person));if(duplicate)fail('This person already has a membership here. Update '+duplicate.id+' instead.',409);}
 if(!record.title||!record.source)fail('A title and provenance source are required.');
 if(!user&&record.knowledgeType==='user-statement'&&(!['conversation','user-entry'].includes(record.source.type)||!record.source.excerpt||!record.source.reference))fail('User-stated facts require a conversation/user-entry reference and explicit excerpt. Otherwise save an observation or inference.');
 if(!user&&meaningful)record.reviewStatus=record.knowledgeType==='user-statement'?'not-required':'needs-review';
 if(!old||clean.category!==undefined&&clean.category!==old.category){if(!Object.hasOwn(clean,'reviewAfter'))record.reviewAfter=new Date(Date.parse(now)+(days[record.category]??14)*86400000).toISOString();}
 if(user&&meaningful){record.userLocked=clean.userLocked??true;record.reviewStatus=clean.reviewStatus??(record.knowledgeType==='user-statement'?'not-required':'needs-review');record.lastConfirmedAt=null;}
 if(user&&clean.reviewStatus==='reviewed')record.lastConfirmedAt=now;
 if(!user&&meaningful)record.lastConfirmedAt=null;
 if(record.supersededBy){get(record.supersededBy);if(record.supersededBy===id)fail('A record cannot supersede itself.');}
 next.records[id]=record;next.revisions[id]??={};next.revisions[id][String(record.version)]={...record,changeReason:text(reason??'Saved context',2000,true)};
 const seq=(next.sequence??0)+1;next.sequence=seq;next.changes[String(seq)]={cursor:String(seq),recordId:id,version:record.version,actor,action:creating?'create':record.status===old.status?'update':record.status,occurredAt:now};return record;
 };
 const run=op=>{if(!object(op))fail('Invalid operation.');if(op.type==='create'){if(!validId(op.id)||Object.hasOwn(next.records,op.id))fail('Record ID already exists or is invalid.',409);return save(op.id,op.record,0,op.changeReason,true);}
 if(op.type==='delete'){if(!user)fail('Only the user can permanently delete context.',403);const r=get(op.recordId);if(r.version!==op.expectedVersion)fail('Refresh before deleting.',409);delete next.records[r.id];delete next.revisions[r.id];const seq=(next.sequence??0)+1;next.sequence=seq;next.changes[String(seq)]={cursor:String(seq),recordId:r.id,actor,action:'delete',occurredAt:now};for(const r2 of Object.values(next.records)){if(r2.relatedRecords?.some(l=>l.module==='livingContext'&&l.recordId===r.id)||r2.supersededBy===r.id||r2.environmentId===r.id)fail('Remove links to this record before deleting it.',409);}return {id:r.id,deleted:true};}
 if(op.type==='archive')return save(op.recordId,{status:'archived'},op.expectedVersion,op.reason);
 if(op.type==='link'){const r=get(op.recordId),link={module:op.targetModule,recordId:op.targetRecordId,relationship:op.relationship};const links=(r.relatedRecords??[]).filter(l=>l.module!==link.module||l.recordId!==link.recordId);return save(op.recordId,{relatedRecords:[...links,link]},op.expectedVersion,'Linked record');}
 if(op.type==='update')return save(op.recordId,op.changes,op.expectedVersion,op.changeReason);
 if(op.type==='merge'){
 const ids=[op.primaryRecordId,...op.secondaryRecordIds];if(ids.length<2||ids.length>11||new Set(ids).size!==ids.length)fail('Choose one primary and 1–10 distinct secondary records.');const originals=ids.map(get);for(const r of originals){if(r.version!==op.expectedVersions?.[r.id])fail('Read every current version before merging.',409);if(r.userLocked&&!user)fail('Cannot merge a user-locked record.',403);}
 // All original sources and records survive in immutable revisions and superseded records.
 const primary=save(op.primaryRecordId,op.mergedContent,op.expectedVersions[op.primaryRecordId],op.reason);
 for(const id of op.secondaryRecordIds)save(id,{status:'superseded',supersededBy:primary.id},op.expectedVersions[id],op.reason);return primary;
 }fail('Unknown context operation.');};
 const result=Array.isArray(operation)?operation.map(run):run(operation);return {root:next,result};
}
export function contextReviewReasons(r,now=new Date().toISOString()){
 if(!r||r.status==='archived')return [];
 return [...(r.reviewStatus==='needs-review'?['needs-review']:[]),...(r.reviewStatus==='disputed'?['disputed']:[]),...(r.reviewAfter&&r.reviewAfter<=now?['review-due']:[]),...(r.expiresAt&&r.expiresAt<=now?['expired']:[])];
}
export function contextQuery(root,args={},mode='search',now=new Date().toISOString()){
 const filters=mode==='timeline'?timelineFilters(args):null,receipt=filters?.operationRequestId?contextOperationReceipt(root,filters.operationRequestId):null;
 const limit=args.maxRecords??args.limit??(mode==='snapshot'?30:50);if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('Limit must be 1–100.');
 if(args.cursor!==undefined&&!/^\d{1,12}$/.test(args.cursor))fail('Invalid cursor.');const offset=Number(args.cursor??0);
 if(mode==='changes'){const list=Object.values(root.changes??{}).filter(Boolean).filter(r=>Number(r.cursor)>offset).sort((a,b)=>Number(a.cursor)-Number(b.cursor));const changes=list.slice(0,limit);return {changes,nextCursor:changes.at(-1)?.cursor??String(offset),hasMore:list.length>limit};}
 const rank={critical:4,high:3,medium:2,low:1};let rows=(receipt?[...new Map(receipt.records.flatMap(row=>{const id=row.reference.slice('livingContext:'.length),record=root.records?.[id];return record&&typeof record==='object'&&!Array.isArray(record)?[[id,{...record,id}]]:[];})).values()]:Object.values(root.records??{})).filter(Boolean).filter(r=>!args.categories||args.categories.includes(r.category));
 if(mode==='snapshot')rows=rows.filter(r=>(args.includeHistorical||r.status==='active'&&(r.timeframe??'present')==='present'&&(!r.validFrom||r.validFrom<=now)&&(!r.validUntil||r.validUntil>now)&&(!r.expiresAt||r.expiresAt>now))&&(args.includeUnconfirmed||!['needs-review','disputed'].includes(r.reviewStatus)));
 if(mode==='review')rows=rows.filter(r=>contextReviewReasons(r,now).length);
 if(filters?.sourceReference!==undefined)rows=rows.filter(r=>r.source?.reference===filters.sourceReference);
 if(filters?.observedFrom||filters?.observedUntil)rows=rows.filter(r=>sourceObservationMatches(r,filters));
 if(args.timeframe)rows=rows.filter(r=>(r.timeframe??'present')===args.timeframe);
 if(args.recordTypes)rows=rows.filter(r=>args.recordTypes.includes(r.recordType??'circumstance'));
 if(mode==='timeline'&&!args.includeArchived)rows=rows.filter(r=>r.status!=='archived');
 if(args.statuses)rows=rows.filter(r=>args.statuses.includes(r.status));
 if(args.relatedRecordIds)rows=rows.filter(r=>r.relatedRecords?.some(l=>args.relatedRecordIds.includes(l.recordId)));
 if(args.query){const q=args.query.toLowerCase().trim();rows=rows.filter(r=>[r.title,r.summary,r.details,...(r.tags??[])].join(' ').toLowerCase().includes(q));}
 rows.sort((a,b)=>mode==='timeline'?(b.occurredAt??b.targetAt??b.validFrom??b.updatedAt).localeCompare(a.occurredAt??a.targetAt??a.validFrom??a.updatedAt)||a.id.localeCompare(b.id):rank[b.importance]-rank[a.importance]||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));const records=rows.slice(offset,offset+limit).map(r=>mode==='snapshot'?{id:r.id,timeframe:r.timeframe??'present',recordType:r.recordType??'circumstance',category:r.category,title:r.title,summary:r.summary,importance:r.importance,confidence:r.confidence,knowledgeType:r.knowledgeType,reviewStatus:r.reviewStatus,updatedAt:r.updatedAt,reviewAfter:r.reviewAfter,stale:!!(r.reviewAfter&&r.reviewAfter<=now),expired:!!(r.expiresAt&&r.expiresAt<=now||r.validUntil&&r.validUntil<=now),version:r.version}:r);
 return {...(receipt?{operationReceipt:receipt}:{}),...(filters&&Object.values(filters).some(v=>v!==undefined)?{retrievalScope:{...filters,filterTarget:'current records and their current source metadata',notice:'Source observation time is distinct from occurrence, creation and update time. Unknown observedAt values do not match date filters. Numeric pagination reads live records, not a fixed snapshot; concurrent edits can change later pages.'}}:{}),records,nextCursor:offset+limit<rows.length?String(offset+limit):null,hasMore:offset+limit<rows.length,total:rows.length,searchMode:'keyword; semantic search is not implemented',snapshotAt:now};
}
