import {timelineFilters} from '../src/capture-retrieval.mjs';
const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
export function timelineFormFilters(values){
 const args={},reference=values.sourceReference.trim(),requestId=values.operationRequestId?.trim();if(requestId){if(!/^[A-Za-z0-9_-]{20,80}$/.test(requestId))throw Error('Use the original operation request ID (20–80 letters, digits, underscores or hyphens).');args.operationRequestId=requestId;}if(reference.length>1000)throw Error('Keep the source reference to 1,000 characters or fewer.');if(reference)args.sourceReference=reference;
 for(const key of ['observedFrom','observedUntil'])if(values[key]){
  const value=values[key],date=new Date(value),pad=n=>String(n).padStart(2,'0');
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)||!Number.isFinite(date.getTime())||`${String(date.getFullYear()).padStart(4,'0')}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`!==value)throw Error('Choose a valid local observation date and time.');
  args[key]=date.toISOString();
 }
 if(args.observedFrom&&args.observedUntil&&args.observedFrom>args.observedUntil)throw Error('The observation end must be on or after the start.');
 return Object.fromEntries(Object.entries(timelineFilters(args)).filter(([,value])=>value!==undefined));
}
export function mountTimelineFilters(onChange){
 const panel=el('details'),form=el('form'),fields={},status=el('p');panel.id='timeline-source-filters';panel.className='timeline-source-filters';status.setAttribute('role','status');
 panel.append(el('summary','Source, observation & receipt filters'),el('p','Match the current source reference exactly. Observation time is when the source was recorded, separate from event dates and future targets. Dates use your browser’s local time and include both endpoints. Records with unknown observation times do not match a date range.'));
 for(const [key,name,type]of [['sourceReference','Exact source reference','text'],['observedFrom','Observed from (local time)','datetime-local'],['observedUntil','Observed through (local time)','datetime-local'],['operationRequestId','Original operation request ID','text']]){const label=el('label',name),input=el('input');input.type=type;input.setAttribute('aria-label',name);if(type==='text')input.maxLength=key==='operationRequestId'?80:1000;label.append(input);fields[key]=input;form.append(label);}
 const apply=el('button','Apply source filters'),clear=el('button','Clear source filters');apply.type='submit';clear.type='button';form.append(apply,clear);panel.append(form,el('p','Optional receipt lookup uses the original operation request ID. A receipt identifies committed results; its operation type and unchanged current content are not assumed.'),status);let applied={};
 const reset=()=>{for(const input of Object.values(fields))input.value='';applied={};status.textContent='No source or observation filter applied.';};reset();
 form.onsubmit=event=>{event.preventDefault();try{const next=timelineFormFilters(Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,input.value])));applied=next;status.textContent=Object.keys(next).length?'Applied: '+Object.entries(next).map(([key,value])=>({sourceReference:'source',observedFrom:'observed from',observedUntil:'observed through',operationRequestId:'request'}[key])+' '+value).join(' · '):'No source or observation filter applied.';onChange();}catch(error){status.textContent=error.message+' Applied filters are unchanged.';}};
 clear.onclick=()=>{reset();onChange();};
 return {element:panel,values:()=>({...applied}),reset,setAvailable(value){panel.hidden=!value;}};
}
