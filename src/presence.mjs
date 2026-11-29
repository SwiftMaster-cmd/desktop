// Projections only. Desktop records and their existing publishers remain authoritative.
import {presenceSuitability} from './presence-relevance.mjs';
const timestamp=value=>typeof value==='string'?Date.parse(value):NaN;
export function selectPresenceInsight(dashboard,radar,{quiet=false,skipped=[],now=Date.now(),surface='library'}={}){
 const mode=dashboard?.effectiveMode??radar?.effectiveMode;
 if(quiet||['rest','vent'].includes(mode))return null;
 const skip=new Set(skipped),rank={current_state:0,personal_evolution:1,connections:2,discovery:3};
 return [dashboard,radar].flatMap((data,index)=>(data?.sections??[]).flatMap(section=>(section.insights??[]).map(record=>({record,origin:index?'radar':'context',lastRefresh:data.lastSuccessfulRefresh??null,category:section.id}))))
  .filter(({record:r})=>r&&typeof r.id==='string'&&!skip.has(r.id)&&['active','exploring'].includes(r.status??'active')&&r.review_status!=='disputed'&&!['incorrect','not_interested','already_resolved','already_familiar'].includes(r.user_feedback?.value)&&(!r.expires_at||timestamp(r.expires_at)>now)&&(!r.review_after||timestamp(r.review_after)>now)&&(!r.snooze_until||timestamp(r.snooze_until)<=now))
  .filter(candidate=>surface!=='now'||presenceSuitability(candidate,{mode,now}).eligible)
  .sort((a,b)=>(rank[a.category]??4)-(rank[b.category]??4))[0]??null;
}
export function presenceAgenda(data,{now=Date.now(),limit=8}={}){
 const events=(data?.events??[]).filter(r=>!r.archived&&Number.isFinite(timestamp(r.startAt))&&Number.isFinite(timestamp(r.endAt))&&timestamp(r.endAt)>=now).sort((a,b)=>timestamp(a.startAt)-timestamp(b.startAt)).slice(0,limit);
 const reminders=(data?.reminders??[]).filter(r=>!r.archived&&!r.completed).sort((a,b)=>(timestamp(a.dueAt)||Infinity)-(timestamp(b.dueAt)||Infinity)).slice(0,limit);
 return {events,reminders};
}
export function presenceLibrary(items,query=''){
 const terms=query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
 return (items??[]).filter(r=>!r.archived&&r.kind==='note'&&terms.every(term=>(String(r.title??'')+' '+String(r.content??'')).toLocaleLowerCase().includes(term))).sort((a,b)=>(Number(b.updatedAt)||timestamp(b.updatedAt)||0)-(Number(a.updatedAt)||timestamp(a.updatedAt)||0)).slice(0,20);
}
export function presenceHost(hub,now=Date.now()){
 if(!hub)return {label:'Laptop not linked',online:false};
 const age=now-timestamp(hub.lastSeenAt),online=Number.isFinite(age)&&age>=-60000&&age<90000;
 return {label:!online?'Laptop offline':hub.runtimeState==='paused'?'Laptop paused':'Laptop online',online:online&&hub.runtimeState!=='paused'};
}
export function presenceSource(source,now=Date.now()){
 const age=now-timestamp(source?.lastSuccessAt),fresh=Number.isFinite(age)&&age>=-60000&&age<=(source?.freshnessSeconds??90)*1000;
 const labels={'authorization-required':'Sign-in needed','reauthorization-required':'Reconnect needed','permission-required':'Permission needed',paused:'Paused',unavailable:'Unavailable','not-reported':'Waiting for a report',partial:'Partly available'};
 return {label:labels[source?.status]??(source?.status==='available'?(fresh?'Available':'Saved report is stale'):'Status unknown'),fresh};
}
export function presenceFeedback(record,value,requestId,now=Date.now()){
 if(!record||typeof record.id!=='string'||!Number.isSafeInteger(record.version)||record.version<1||!['useful','not_interested','revisit_later'].includes(value))throw Error('Refresh this perspective before giving feedback.');
 return {id:record.id,expectedVersion:record.version,feedback:value,requestId,...(value==='revisit_later'?{snoozeUntil:new Date(now+86400000).toISOString()}:{})};
}
