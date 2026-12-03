import {safeSourceVersion} from './source-version.mjs';
import {normalizeArchive} from './firebase-json.mjs';
import {AppError} from './item.mjs';
export const sections=[['current_state','Your Life Right Now'],['opportunities',"What’s Possible"],['energy_allocation','Where Your Energy Goes'],['dead_ends','Diminishing Returns'],['connections','Things Coming Together'],['personal_evolution',"How You’re Changing"],['discovery','Discovery Radar'],['available_now','What You Could Do Right Now']].map(([id,title])=>({id,title}));
export const modes=['auto','vent','reflect','develop','explore','entertain','rest'];
const fail=(m,s=400)=>{throw new AppError(s,m);};
const str=(v,max,required=false)=>{if(typeof v!=='string'||v.length>max||required&&!v.trim())fail('Invalid text; maximum '+max+' characters.');return v.trim();};
const select=(v,a)=>{if(!a.includes(v))fail('Invalid value: '+v);return v;};
const date=v=>{if(v===null)return null;if(typeof v!=='string'||!/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(v)||!Number.isFinite(Date.parse(v)))fail('Use an ISO timestamp with timezone.');return new Date(v).toISOString();};
export const sourceId=v=>typeof v==='string'&&/^(livingContext|foundations|notes|contacts|harvest|calendar|reminders):[A-Za-z0-9_-]{1,128}$/.test(v);
export const insightFields={resource_urls:{type:"array",maxItems:5,items:{type:"string",maxLength:1000}},novelty_reason:{type:'string',maxLength:2000},first_step:{type:'string',maxLength:2000},radar_domain:{type:'string',enum:['subject','activity','skill','experience']},category:{type:'string',enum:sections.map(s=>s.id)},title:{type:'string',minLength:1,maxLength:160},summary:{type:'string',minLength:1,maxLength:2000},reasoning:{type:'string',maxLength:5000},why_now:{type:'string',maxLength:2000},potential_value:{type:'string',maxLength:2000},tradeoffs:{type:'array',maxItems:10,items:{type:'string',maxLength:1000}},suggested_actions:{type:'array',maxItems:10,items:{type:'string',maxLength:1000}},alternative_directions:{type:'array',maxItems:10,items:{type:'string',maxLength:1000}},source_record_ids:{type:'array',maxItems:30,items:{type:'string',pattern:'^(livingContext|foundations|notes|contacts|harvest|calendar|reminders):[A-Za-z0-9_-]{1,128}$'}},knowledge_type:{type:'string',enum:['fact','observation','inference','hypothesis','recommendation']},confidence:{type:'string',enum:['low','medium','high']},priority:{type:'string',enum:['low','medium','high']},status:{type:'string',enum:['active','dismissed','exploring','resolved','expired','superseded']},review_after:{type:['string','null']},expires_at:{type:['string','null']},energy_classification:{type:'string',enum:['develop','maintain','reduce','protect','explore','release']},interaction_mode:{type:'string',enum:modes.slice(1)}};
export function normalizeInsight(input){
 if(!input||typeof input!=='object'||Array.isArray(input))fail('Provide an insight object.');const out={};
 for(const [k,v]of Object.entries(input)){
 const field=insightFields[k];if(!field)fail('Unsupported insight field: '+k);
 if(field.enum)out[k]=select(v,field.enum);
 else if(['review_after','expires_at'].includes(k))out[k]=date(v);
 else if(field.type==='array'){if(!Array.isArray(v)||v.length>field.maxItems)fail('Too many '+k);out[k]=[...new Set(v.map(x=>str(x,field.items.maxLength??180,true)))];if(k==='resource_urls'&&out[k].some(url=>{try{return new URL(url).protocol!=='https:';}catch{return true;}}))fail('Resource links must be HTTPS URLs.');if(k==='source_record_ids'&&out[k].some(s=>!sourceId(s)))fail('Source IDs must include the module prefix.');}
 else out[k]=str(v,field.maxLength,!!field.minLength);
 }return out;
}
export function applyIntelligence(root,operations,{actor='assistant',now=new Date().toISOString()}={}){
 const next=structuredClone(normalizeArchive(root));next.insights??={};next.revisions??={};if(!Array.isArray(operations)||!operations.length||operations.length>20)fail('Publish 1–20 insights in one operation.');const results=[];let synthesized=false;
 for(const op of operations){if(!/^[A-Za-z0-9_-]{1,128}$/.test(op.id??'')||['__proto__','constructor','prototype'].includes(op.id))fail('Invalid insight ID.');const old=next.insights[op.id];if(old){if(op.expectedVersion!==old.version)fail('Insight changed. Read the current version and retry.',409);if(actor==='assistant'&&old.userLocked)fail('This insight was corrected or disputed by the user.',403);}else if(op.expectedVersion!==undefined&&op.expectedVersion!==0)fail('New insight must have version 0.',409);
 const clean=normalizeInsight(op.insight??{});if(actor==='assistant'&&old?.status==='dismissed'&&['active','exploring'].includes(clean.status))fail('The user dismissed this idea. Do not reactivate it.',403);const r={reasoning:'',why_now:'',potential_value:'',tradeoffs:[],suggested_actions:[],alternative_directions:[],source_record_ids:[],knowledge_type:'inference',confidence:'low',priority:'medium',status:'active',...old,...clean,id:op.id,created_at:old?.created_at??now,updated_at:now,version:(old?.version??0)+1,updated_by:actor};
 if(actor==='assistant'&&old&&old.knowledge_type!=='fact'&&r.knowledge_type==='fact')fail('Do not promote an interpretation into a fact. Preserve its knowledge type or create a separately sourced factual record.',403);
 if(Object.keys(clean).some(k=>k!=='status')){r.synthesized_at=now;synthesized=true;}else if(old)r.synthesized_at=old.synthesized_at??old.created_at??null;
 if(!r.title||!r.summary||!r.category)fail('An insight requires category, title and summary.');
 const material=Object.keys(clean).some(k=>k!=='status'&&JSON.stringify(clean[k])!==JSON.stringify(old?.[k]));
 if(material||!old){r.review_status=r.knowledge_type==='fact'?'source-stated':'unconfirmed';r.user_feedback=old?.user_feedback??null;}
 if(!old&&!r.review_after)r.review_after=new Date(Date.parse(now)+7*86400000).toISOString();
 if(!r.source_record_ids.length&&['fact','observation','inference','hypothesis'].includes(r.knowledge_type))fail('Personal insights require at least one source. Unsourced discovery ideas must be recommendations.');
 r.related_module_ids=[...new Set(r.source_record_ids.map(s=>s.split(':')[0]))];
 const duplicate=Object.values(next.insights).find(x=>x.id!==r.id&&['active','exploring','dismissed','resolved'].includes(x.status)&&x.category===r.category&&x.title.trim().toLowerCase()===r.title.toLowerCase());if(duplicate)fail('A matching active insight exists. Update '+duplicate.id+' instead.',409);
 next.insights[r.id]=r;next.revisions[r.id]??={};next.revisions[r.id][String(r.version)]={...r,change_reason:str(op.reason??'Assistant publication',2000,true)};results.push(r);
 }if(synthesized)next.last_successful_refresh=now;return {root:next,insights:results};
}
export function feedbackIntelligence(root,{id,expectedVersion,feedback,correction,snoozeUntil,mode},{now=new Date().toISOString()}={}){
 const next=structuredClone(normalizeArchive(root));if(mode!==undefined){next.mode=select(mode,modes);return {root:next};}const r=next.insights?.[id];if(!r)fail('Insight not found.',404);if(r.version!==expectedVersion)fail('Refresh before submitting feedback.',409);
 const value=select(feedback,['useful','not_useful','incorrect','already_resolved','interested','not_interested','confirm','revisit_later','correction','already_familiar']);
 const updated={...r,version:r.version+1,updated_at:now,updated_by:'user',user_feedback:{value,at:now}};
 if(value==='confirm'){updated.review_status='reviewed';}if(['incorrect','correction'].includes(value)){updated.userLocked=true;updated.review_status='disputed';if(correction){updated.summary=str(correction,2000,true);updated.review_status='reviewed';updated.user_feedback.correction=updated.summary;}}
 if(['not_useful','not_interested','already_familiar'].includes(value))updated.status='dismissed';if(value==='already_resolved')updated.status='resolved';if(value==='interested')updated.status='exploring';if(value==='revisit_later'){updated.snooze_until=date(snoozeUntil);if(!updated.snooze_until||updated.snooze_until<=now)fail('Choose a future revisit date.');}
 next.insights[id]=updated;next.revisions??={};next.revisions[id]??={};next.revisions[id][String(updated.version)]={...updated,change_reason:'User feedback: '+value};return {root:next,insight:updated};
}
export function intelligenceDashboard(root,{contextSequence=0,sourceVersions={},now=new Date().toISOString(),mode=root.mode??'auto'}={}){
 select(mode,modes);const effectiveMode=mode==='auto'?(root.detected_mode??'reflect'):mode;
 const expired=r=>r.expires_at&&r.expires_at<=now;
 const affectedRecords=r=>(r.source_record_ids??[]).flatMap(reference=>{
  const recorded=r.source_versions?.[reference],current=sourceVersions[reference];
  const status=current===undefined?'missing-or-unavailable':safeSourceVersion(recorded)===null||safeSourceVersion(current)===null?'unknown':current!==recorded?'changed':null;
  return status?[{reference,expectedVersion:safeSourceVersion(recorded),currentVersion:safeSourceVersion(current),status}]:[];
 });
 const stale=r=>r.review_after&&r.review_after<=now||affectedRecords(r).length>0;
 let rows=Object.values(root.insights??{}).filter(Boolean);const outdatedRows=rows.filter(r=>['active','exploring'].includes(r.status)&&(expired(r)||stale(r)));const outdated=outdatedRows.length;const outdatedInsights=outdatedRows.map(r=>({id:r.id,reference:'insight:'+r.id,expired:!!expired(r),reviewDue:!!r.review_after&&r.review_after<=now,affectedRecords:affectedRecords(r)}));
 rows=rows.filter(r=>['active','exploring'].includes(r.status)&&!expired(r)&&!stale(r)&&r.review_status!=='disputed'&&(!r.snooze_until||r.snooze_until<=now));
 if(['vent','rest'].includes(effectiveMode))rows=rows.filter(r=>r.category==='current_state'||r.interaction_mode===effectiveMode);if(effectiveMode==='entertain')rows=rows.filter(r=>['current_state','discovery','available_now'].includes(r.category)&&(!r.interaction_mode||r.interaction_mode==='entertain'));
 const rank={high:3,medium:2,low:1};rows.sort((a,b)=>rank[b.priority]-rank[a.priority]||b.updated_at.localeCompare(a.updated_at));
 const groups=sections.map(s=>({...s,insights:rows.filter(r=>r.category===s.id).slice(0,3)}));
 return {sections:groups,mode,effectiveMode,modeSource:mode==='auto'?'assistant-selected; defaults to reflect when unknown':'user override',lastSuccessfulRefresh:root.last_successful_refresh??null,needsRefresh:!root.last_successful_refresh||root.context_sequence!==contextSequence||outdated>0||!!root.refresh_requested_at&&root.refresh_requested_at>root.last_successful_refresh,contextSequence,outdatedCount:outdated,outdatedInsights,refreshRequestedAt:root.refresh_requested_at??null,backgroundRefreshConfigured:false,notice:'Refresh checks sources and queues a request. Synthesis requires an assistant with the connected tools. No background service or model API is configured.',emptyReason:!Object.keys(root.insights??{}).length?'No assistant insights have been published yet.':!rows.length?'Insights are stale, snoozed, retired or hidden by this mode.':null};
}
