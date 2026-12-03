import {safeSourceVersion} from '../src/source-version.mjs';
import {inboxSourceTarget,inspectInboxSource} from './inbox-source-record.mjs';
export {inboxSourceTarget,inspectInboxSource} from './inbox-source-record.mjs';
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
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
