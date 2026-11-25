import {AppError} from './item.mjs';
import {recordFields} from './living-context.mjs';
const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const requestId={type:'string',pattern:'^[A-Za-z0-9_-]{20,80}$'},record=schema(recordFields,['category','title','source']);
const defs=[
 ['capture_structured_data','Preserve a supplied JSON object inside a sourced past/present/future record without inventing its meaning. Provide a title/category/source and optional summary in record. The original JSON is kept in details; interpretations still need user review.',schema({record,data:{type:'object',additionalProperties:true},requestId},['record','data','requestId']),false],
 ['record_experience','Capture a past experience, memory, decision or milestone with provenance. Provide occurredAt only when the exact timestamp is known; use dateLabel for approximate dates. Preserves history, and does not turn a past event into current context.',schema({record,requestId},['record','requestId']),false],
 ['record_current_context','Capture something true now, with provenance and optional validity/review dates. Search for an existing record first; update it instead of duplicating it. Does not promote an interpretation into a confirmed fact.',schema({record,requestId},['record','requestId']),false],
 ['record_future_intention','Capture a future idea, intention, desired experience or commitment. Target dates are optional; uncertainty stays explicit. Does not create tasks, reminders or calendar events.',schema({record,requestId},['record','requestId']),false],
 ['capture_conversation','Atomically capture a dated conversation summary and up to 19 related past/present/future entries. Supply a conversation reference, excerpt and optional observedAt timestamp. Routine user-stated facts need exact source excerpts; interpretations stay unconfirmed. This captures supplied material only, not continuous chat ingestion.',schema({reference:{type:'string',minLength:1,maxLength:1000},excerpt:{type:'string',maxLength:4000},observedAt:{type:['string','null']},summary:{type:'string',maxLength:2000},entries:{type:'array',minItems:0,maxItems:19,items:schema({...recordFields,source:recordFields.source},['category','title'])},requestId},['reference','entries','requestId']),false],
 ['import_context_records','Atomically add 1–20 prepared structured records from JSON, files, notes or a conversation. Keep original text in details and attach source references; never silently reinterpret imported data. Reuse the same requestId for retries. This appends new records, not a full archive restore.',schema({records:{type:'array',minItems:1,maxItems:20,items:record},requestId},['records','requestId']),false],
 ['get_life_timeline','Read paginated past/present/future records without confusing creation time with occurrence time. Legacy context defaults to present, circumstance. Dates marked only with dateLabel remain approximate; updatedAt is a fallback sort, not an event date.',schema({timeframe:recordFields.timeframe,recordTypes:{type:'array',maxItems:8,items:recordFields.recordType},query:{type:'string',maxLength:500},includeArchived:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:100},cursor:{type:'string',pattern:'^\\d{1,12}$'}}),true]
];
export const captureTools=defs.map(([name,description,inputSchema,readOnlyHint])=>({name,description,inputSchema,annotations:{readOnlyHint,...(!readOnlyHint?{destructiveHint:false}:{})}}));
export function mapCapture(name,args){
 if(!args||typeof args!=='object')throw new AppError(400,'Provide capture arguments.');
 if(name==='capture_structured_data'){if(!args.record||!args.data||typeof args.data!=='object'||Array.isArray(args.data))throw new AppError(400,'Provide a record and JSON object.');const details=(args.record.details?args.record.details+'\n\n':'')+JSON.stringify(args.data,null,2);return {name:'create_context_record',args:{record:{...args.record,details},requestId:args.requestId}};}
 if(['record_experience','record_current_context','record_future_intention'].includes(name)){
 if(!args.record||typeof args.record!=='object'||Array.isArray(args.record))throw new AppError(400,'Provide a structured record.');
 const defaults=name==='record_experience'?{timeframe:'past',recordType:'experience',status:'dormant'}:name==='record_future_intention'?{timeframe:'future',recordType:'intention',commitment:'intention',status:'active'}:{timeframe:'present',recordType:'circumstance',status:'active'};
 return {name:'create_context_record',args:{record:{...defaults,...args.record,timeframe:defaults.timeframe},requestId:args.requestId}};
 }
 if(name==='import_context_records'){if(!Array.isArray(args.records)||!args.records.length||args.records.length>20)throw new AppError(400,'Provide 1–20 prepared records.');return {name:'batch_update_context',args:{operations:args.records.map(record=>({type:'create',record})),requestId:args.requestId}};}
 if(name==='capture_conversation'){
 if(typeof args.reference!=='string'||!args.reference.trim()||args.reference.length>1000||!Array.isArray(args.entries)||args.entries.length>19)throw new AppError(400,'Provide a conversation reference and up to 19 entries.');
 if(args.excerpt!==undefined&&(typeof args.excerpt!=='string'||args.excerpt.length>4000))throw new AppError(400,'Excerpt must be at most 4000 characters.');
 const source={type:'conversation',reference:args.reference,excerpt:args.excerpt??null,observedAt:args.observedAt??null};
 const records=args.entries.map(entry=>({...entry,source:{...source,...entry.source,type:'conversation',reference:args.reference}}));
 if(args.summary){if(typeof args.summary!=='string'||args.summary.length>2000)throw new AppError(400,'Summary must be at most 2000 characters.');records.unshift({category:'circumstances',title:args.summary.slice(0,160),summary:args.summary,recordType:'conversation',timeframe:'past',status:'dormant',knowledgeType:'observation',source});}
 if(!records.length)throw new AppError(400,'Provide a summary or at least one entry.');return {name:'batch_update_context',args:{operations:records.map(record=>({type:'create',record})),requestId:args.requestId}};
 }
 return {name,args};
}
