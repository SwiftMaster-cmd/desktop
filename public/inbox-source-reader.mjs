import {validId} from '../src/living-context.mjs';
import {safeSourceVersion} from '../src/source-version.mjs';
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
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
const label=value=>value.replaceAll('_',' ').replace(/([A-Z])/g,' $1').replace(/^./,v=>v.toUpperCase());
export function createInboxSourceReader({api,isActive=()=>true}){
 const element=el('dialog',undefined,'foundation-dialog inbox-source-reader');element.setAttribute('aria-label','Original review source');let sequence=0;
 function clear(){sequence++;if(element.open)element.close();element.replaceChildren();}
 element.addEventListener('close',()=>{if(!element.open){sequence++;element.replaceChildren();}});
 async function open(row){if(!isActive())return;const request=++sequence;element.replaceChildren();const close=el('button','Close','button secondary'),reload=el('button','Reload original','button secondary'),status=el('p'),body=el('article',undefined,'foundation-reading');close.type=reload.type='button';close.onclick=clear;reload.onclick=()=>open(row);reload.disabled=true;status.setAttribute('role','status');const head=el('div',undefined,'dialog-header');head.append(el('h2','Original review source'),close);element.append(head,status,body,reload);if(!element.open)element.showModal();
  try{const target=inboxSourceTarget(row),listed=safeSourceVersion(row.version);status.textContent='Reading '+target.reference+'…';const response=await api(target.path);if(!isActive()||request!==sequence||!element.open)return;const saved=inspectInboxSource(response,target),version=v=>v===null?'unknown':JSON.stringify(v);status.textContent=target.reference+' · Listed version '+version(listed)+' · Current version '+version(saved.version)+'. '+(listed===null||saved.version===null?'Version comparison is unavailable.':listed===saved.version?'Versions match at this read.':'The source changed since this review summary was loaded.');
   body.append(el('h3',saved.title),el('p','Status: '+(saved.metadata.status??'unknown')+' · Review: '+(saved.metadata.reviewStatus??saved.metadata.review_status??'unknown')+' · Knowledge: '+(saved.metadata.knowledgeType??saved.metadata.knowledge_type??'not recorded')+(saved.metadata.userLocked?' · User locked':'')+(saved.metadata.archived?' · Archived':'')+(saved.metadata.deleted?' · Marked deleted':''),'context-badge'),el('p','Current saved content, read-only. Reading does not verify its claims or change this review.'));for(const [key,text]of Object.entries(saved.content))body.append(el('h4',label(key)),el('p',text));const details=el('details');details.append(el('summary','Source, status & provenance'),el('pre',JSON.stringify(saved.metadata,null,2)));body.append(details);
  }catch(error){if(isActive()&&request===sequence&&element.open)status.textContent=error.status===404?'The original record is unavailable. This does not resolve or confirm the review.':'Could not read the original record: '+error.message;}
  finally{if(isActive()&&request===sequence&&element.open)reload.disabled=false;}
 }
 return {element,open,clear};
}
