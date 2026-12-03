import {validId} from '../src/living-context.mjs';
import {safeSourceVersion} from '../src/source-version.mjs';
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
export function inboxSourceTarget(row){
 if(!object(row)||!['livingContext','foundations','intelligence'].includes(row.sourceModule)||!validId(row.sourceRecordId)||row.reference!==(row.sourceModule==='intelligence'?'insight':row.sourceModule)+':'+row.sourceRecordId)throw Error('Choose a valid original review source.');
 const id=row.sourceRecordId,path=row.sourceModule==='foundations'?'/api/foundations/'+encodeURIComponent(id):row.sourceModule==='livingContext'?'/api/context?action=get_context_record&args='+encodeURIComponent(JSON.stringify({recordId:id})):'/api/intelligence?action=get_insight_history&args='+encodeURIComponent(JSON.stringify({id,limit:1}));
 return {id,reference:row.reference,module:row.sourceModule,path,key:row.sourceModule==='intelligence'?'insight':'record'};
}
const contentFields={livingContext:['summary','details'],foundations:['text','currentInterpretation','practice','sourceContext','originalDate'],intelligence:['summary','reasoning','why_now','novelty_reason','first_step','potential_value']};
const metadataFields=['category','section','status','reviewStatus','review_status','knowledgeType','knowledge_type','confidence','importance','priority','origin','sourceId','sourceVerification','updatedAt','updated_at','createdAt','created_at','reviewAfter','review_after','expiresAt','expires_at','occurredAt','validFrom','validUntil','targetAt','dateLabel','commitment','timeframe','recordType','lastConfirmedAt','supersededBy','snooze_until'];
export function inspectInboxSource(value,target){
 const record=value?.[target.key];if(!object(record)||Object.hasOwn(record,'id')&&record.id!==target.id||![record.title,...contentFields[target.module].map(k=>record[k])].some(v=>typeof v==='string'&&v.length))throw Error('The original source response could not be verified.');
 const content=Object.fromEntries(contentFields[target.module].filter(k=>typeof record[k]==='string'&&record[k]).map(k=>[k,record[k]])),metadata={};
 for(const k of metadataFields)if(typeof record[k]==='string')metadata[k]=record[k];for(const k of ['userLocked','archived','deleted'])if(typeof record[k]==='boolean')metadata[k]=record[k];
 for(const k of ['tags','tradeoffs','suggested_actions','alternative_directions','resource_urls','source_record_ids'])if(Array.isArray(record[k]))metadata[k]=record[k].filter(v=>typeof v==='string').slice(0,30);
 if(object(record.source))metadata.source=Object.fromEntries(['type','reference','excerpt','observedAt'].filter(k=>typeof record.source[k]==='string').map(k=>[k,record.source[k]]));
 if(Array.isArray(record.relatedRecords))metadata.relatedRecords=record.relatedRecords.filter(object).slice(0,30).map(r=>Object.fromEntries(['module','recordId','relationship'].filter(k=>typeof r[k]==='string').map(k=>[k,r[k]])));
 if(object(record.source_versions))metadata.sourceVersions=Object.fromEntries((metadata.source_record_ids??[]).filter(ref=>safeSourceVersion(record.source_versions[ref])!==null).map(ref=>[ref,record.source_versions[ref]]));
 if(object(record.user_feedback))metadata.feedback=Object.fromEntries(['value','at','correction'].filter(k=>typeof record.user_feedback[k]==='string').map(k=>[k,record.user_feedback[k]]));
 return {title:typeof record.title==='string'?record.title:'Original source record',version:safeSourceVersion(record.version),content,metadata};
}
