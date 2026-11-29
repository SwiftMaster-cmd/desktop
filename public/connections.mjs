import {mountDataHub} from "./data-hub.mjs";
import {mountICloudEditor} from "./icloud-editor.mjs";
import {mountConnectionsOverview} from "./connections-overview.mjs";
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
export function mountConnections({api,toast,navigate}){
 const hub=mountDataHub({api,toast});let reportOrigin='';
 const overview=mountConnectionsOverview({api,navigate,onRefreshAll:()=>Promise.allSettled([loadSystem(),checkApple()])});
 const $=s=>document.querySelector(s);let active=false,epoch=0,loading=false,last=null,appleData=null,authorized=false,appleLoading=false,copying=false,lastAppleAttempt=0;
 const listState={events:{open:false,query:""},contacts:{open:false,query:""}};
 const identity=(kind,r)=>kind+"|"+(r.ref??r.sourceUid??r.displayName)+"|"+(kind==="events"?(r.sourceUid??"")+"|"+r.startText:"");
 const editor=mountICloudEditor({api,toast,onSaved:()=>loadApple({afterWrite:true})});
 const selectedContacts=new Set(),selectedEvents=new Set();
 const bytes=n=>{const g=n/1024**3;return g<1?(n/1024**2).toFixed(0)+' MB':g.toFixed(1)+' GB';};
 function clearApple(){for(const state of Object.values(listState)){state.open=false;state.query='';}appleData=null;selectedContacts.clear();selectedEvents.clear();$('#icloud-results').replaceChildren();$('#icloud-password').value='';}
 function ageStatus(){if(!last)return;const age=Math.max(0,Math.floor((Date.now()-Date.parse(last.receivedAt))/1000));$('#system-status').textContent=reportOrigin+' · '+(age<90?'Live':'Stale — computer offline or reporter stopped')+(age<90?` · Last received ${age}s ago`:' · Last received '+new Date(last.receivedAt).toLocaleString());$('#system-status').dataset.live=String(age<90);}
 async function loadSystem(){
  if(loading)return;loading=true;const generation=epoch;$('#system-refresh').disabled=true;
  try{
   let intake;try{intake=await hub.load();}catch(error){if(generation===epoch)overview.hubError(error.message);throw error;}if(generation!==epoch)return;overview.hub(intake);const result=intake.systemReport?.latest?intake.systemReport:await api('/api/system-report');reportOrigin=intake.systemReport?.latest?'Private Firebase · laptop hub':'Legacy reporter · site storage';if(generation!==epoch)return;last=result.latest;
   const target=$('#system-metrics');target.replaceChildren();
   overview.system(last,reportOrigin);
   if(!last){$('#system-status').textContent='Waiting for the first report from your computer.';return;}
   const card=(label,value,detail)=>{const c=el('div','system-metric');c.append(el('span','muted',label),el('strong','',value),el('span','muted',detail));target.append(c);};
   card('CPU',last.cpuPercent.toFixed(1)+'%','Current utilization');
   card('Memory',(last.memoryUsed/last.memoryTotal*100).toFixed(0)+'%',`${bytes(last.memoryUsed)} of ${bytes(last.memoryTotal)}`);
   card('Root storage',(last.diskUsed/last.diskTotal*100).toFixed(0)+'%',`${bytes(last.diskUsed)} of ${bytes(last.diskTotal)}`);
   card('Power',last.batteryPercent===null?'No battery':last.batteryPercent+'%',last.batteryPercent===null?'Battery not reported by this computer':last.powerOnline===true?'Plugged in':last.powerOnline===false?'On battery':last.charging?'Charging / full':'Power source not reported');
   card('Uptime',Math.floor(last.uptimeSeconds/3600)+'h '+Math.floor(last.uptimeSeconds%3600/60)+'m','Since the last system boot');
   const history=result.history??[];const graph=$('#system-cpu-chart');graph.replaceChildren();
   if(history.length>1){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 300 80');svg.setAttribute('role','img');svg.setAttribute('aria-label','Recent CPU usage, from 0 to 100 percent');const line=document.createElementNS(svg.namespaceURI,'polyline');line.setAttribute('points',history.map((r,i)=>`${i*300/(history.length-1)},${80-Math.min(100,Math.max(0,r.cpuPercent))*.8}`).join(' '));line.setAttribute('fill','none');line.setAttribute('stroke','currentColor');line.setAttribute('stroke-width','2');svg.append(line);graph.append(svg,el('p','muted',`${history.length} recent samples · 0–100% CPU · Latest at ${new Date(last.receivedAt).toLocaleTimeString()}`));}
   ageStatus();
  }catch(error){if(generation===epoch){overview.systemError(error.message);}if(generation===epoch)$('#system-status').textContent='Report check failed. '+error.message+(last?' Last displayed report: '+new Date(last.receivedAt).toLocaleString():'');}
  finally{if(generation===epoch){loading=false;$('#system-refresh').disabled=false;}}
 }
 function appleState(result){
  authorized=!!result.connected;if(!authorized)clearApple();overview.icloud(result);
  $('#icloud-status').textContent=authorized?`Calendar & Contacts connected · Editing enabled · Last verified ${new Date(result.verifiedAt??result.checkedAt).toLocaleString()}`:'Not connected. Authorize iCloud below.';
  $('#icloud-form').hidden=authorized;$('#icloud-controls').hidden=!authorized;
  $('#settings-apple-preview').textContent=authorized?'Calendar & Contacts connected':'Website sync not connected';
 }
 async function checkApple(){const generation=epoch;try{const result=await api('/api/icloud');if(generation===epoch){appleState(result);if(authorized)loadApple();}}catch(error){if(generation===epoch){$('#icloud-status').textContent=error.message;overview.icloud({error:error.message});}}}
 $('#system-refresh').onclick=loadSystem;
 $('#icloud-form').onsubmit=async event=>{
  event.preventDefault();const button=$('#icloud-connect');if(button.disabled)return;button.disabled=true;$('#icloud-status').textContent='Verifying Calendar & Contacts access…';const generation=epoch;
  try{const result=await api('/api/icloud',{method:'POST',body:JSON.stringify({username:$('#icloud-email').value.trim(),password:$('#icloud-password').value.trim()})});if(generation===epoch){appleState(result);toast('iCloud access verified.');loadApple();}}
  catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message;}
  finally{$('#icloud-password').value='';button.disabled=false;}
 };
 $('#icloud-disconnect').onclick=async()=>{
  if(editor.open||appleLoading||copying){toast('Finish the current iCloud action first.');return;}
  const b=$('#icloud-disconnect');b.disabled=true;const generation=epoch;
  try{await api('/api/icloud',{method:'DELETE'});if(generation===epoch){clearApple();editor.lock();appleState({connected:false});toast('Website iCloud credentials removed. Existing desktop snapshots remain.');}}
  catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message;}finally{b.disabled=false;}
 };
 async function loadApple({afterWrite=false,automatic=false}={}){
  if(appleLoading||copying||!authorized||editor.open&&!afterWrite)return;
  const b=$('#icloud-load');b.disabled=true;appleLoading=true;lastAppleAttempt=Date.now();
  $('#icloud-status').textContent=afterWrite?'Saved to iCloud. Refreshing the lists…':automatic?'Checking iCloud for changes…':'Reading iCloud…';const generation=epoch;
  try{
   const result=await api('/api/icloud/refresh',{method:'POST',body:'{}'});if(generation!==epoch)return;
   appleData=result;for(const [kind,selection]of [['contacts',selectedContacts],['events',selectedEvents]]){const valid=new Set(result[kind].map(r=>identity(kind,r)));for(const id of selection)if(!valid.has(id))selection.delete(id);}
   appleState(result);renderApple();
   $('#icloud-status').textContent='Updated from iCloud '+new Date(result.checkedAt).toLocaleTimeString()+'. '+($('#icloud-auto-refresh').checked?'Auto-refresh every minute while visible.':'Automatic refresh paused.');
  }catch(error){if(generation===epoch)$('#icloud-status').textContent=(afterWrite?'Saved to iCloud, but the list refresh failed. ':'Refresh failed. ')+error.message+(appleData?' Previously displayed data is stale.':'');}
  finally{if(generation===epoch){appleLoading=false;b.disabled=false;}}
 }
 $('#icloud-load').onclick=()=>loadApple();
 $('#icloud-auto-refresh').onchange=()=>{if($('#icloud-auto-refresh').checked&&authorized)loadApple();else if(authorized)$('#icloud-status').textContent='Automatic refresh paused. Select Refresh iCloud to check for changes.';};
 $('#icloud-new-contact').onclick=()=>editor.create('contacts',appleData?.addressBookTargets);
 $('#icloud-new-event').onclick=()=>editor.create('events',appleData?.calendarTargets);
 function renderApple(){
  const focused=document.activeElement?.matches('#icloud-results input[type=search]')?{key:document.activeElement.dataset.icloudSearch,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd}:null;
  const root=$('#icloud-results');root.replaceChildren();if(!appleData)return;
  root.append(el('p','muted',`Calendar window: now through ${new Date(appleData.rangeEnd).toLocaleDateString()}. Showing up to 500 events and 500 contacts across up to 8 calendars and 3 address books.`));
  const list=(key,label,selection)=>{
   const details=el('details','icloud-list');details.open=listState[key].open;details.ontoggle=()=>{if(details.isConnected)listState[key].open=details.open;};details.append(el('summary','',`${label} · ${appleData[key].length}`));
   const filter=el('input');filter.type='search';filter.dataset.icloudSearch=key;filter.placeholder='Search '+label.toLowerCase();filter.setAttribute('aria-label','Search iCloud '+label.toLowerCase());filter.value=listState[key].query;details.append(filter);const rows=el('div');details.append(rows);
   const copy=el('button','button secondary','Copy selected as desktop snapshots');const count=el('p','muted',selection.size?selection.size+' selected':'None selected');copy.disabled=!selection.size;
   const paint=()=>{
    rows.replaceChildren();const matches=appleData[key].filter(r=>(r.displayName??r.title).toLowerCase().includes(filter.value.toLowerCase()));
    for(const r of matches.slice(0,30)){
     const row=el('div','icloud-source-record'),label=el('label','icloud-preview-row'),text=el('span','',r.displayName??r.title);
     if(key==='contacts'||r.importable){const check=el('input');check.type='checkbox';check.setAttribute('aria-label','Select '+(r.displayName??r.title)+' for desktop snapshot');check.checked=selection.has(identity(key,r));check.onchange=()=>{check.checked?selection.add(identity(key,r)):selection.delete(identity(key,r));count.textContent=selection.size+' selected';copy.disabled=!selection.size;};label.append(check);}
     label.append(text);if(key==='events')label.append(el('small','muted',r.startText+(r.allDay?' · All day':'')));else label.append(el('small','muted',[r.email,r.phone].filter(Boolean).join(' · ')));row.append(label);
     if(r.ref){const edit=el('button','button subtle','Edit in iCloud');edit.onclick=()=>{if(!copying&&!appleLoading)editor.edit(r);else toast('Wait for the current iCloud action to finish.');};row.append(edit);}rows.append(row);
    }
    rows.append(el('p','muted',`Showing ${Math.min(30,matches.length)} of ${matches.length} matches. Search to find more.`));
   };filter.oninput=()=>{listState[key].query=filter.value;paint();};paint();
   copy.onclick=async()=>{
    if(copying||appleLoading)return;copying=true;copy.disabled=true;const generation=epoch;let imported=0;
    try{
     const chosen=appleData[key].filter(r=>selection.has(identity(key,r)));
     if(key==='contacts'){const result=await api('/api/contacts/import',{method:'POST',body:JSON.stringify({contacts:chosen})});imported=result.imported;}
     else{
      const {events}=await api('/api/organizer');const identities=new Set(events.map(e=>`${e.title}|${e.startAt}|${e.endAt}`));
      for(const event of chosen){if(generation!==epoch)return;const id=`${event.title}|${event.startAt}|${event.endAt}`;if(identities.has(id))continue;
       await api('/api/events',{method:'POST',body:JSON.stringify({title:event.title,startAt:event.startAt,endAt:event.endAt,timeZone:'UTC',location:event.location,details:'Desktop snapshot from iCloud. Edit the source in Connections to change iCloud.\n\n'+event.details})});identities.add(id);imported++;
      }
     }
     if(generation===epoch){selection.clear();count.textContent=`${imported} copied. Existing matches skipped. Snapshots are independent; use Edit in iCloud to change the Apple source.`;paint();toast('Desktop snapshots saved.');}
    }catch(error){if(generation===epoch)count.textContent=`${imported} copied before the error. ${error.message} Refresh the desktop before retrying.`;}finally{copying=false;copy.disabled=!selection.size;}
   };details.append(count,copy);root.append(details);
  };
  list('events','Calendar events',selectedEvents);list('contacts','Contacts',selectedContacts);
  if(focused){const field=root.querySelector(`[data-icloud-search=${focused.key}]`);field?.focus({preventScroll:true});field?.setSelectionRange(focused.start,focused.end);}
 }
 const refreshIfDue=()=>{if(active&&!document.hidden&&authorized&&$('#icloud-auto-refresh').checked&&Date.now()-lastAppleAttempt>=60000)loadApple({automatic:true});};
 const timer=setInterval(()=>{if(active&&!document.hidden)loadSystem();refreshIfDue();},10000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&active){loadSystem();refreshIfDue();}});
 return {setView(view){const next=view==='connections';if(next&&!active){active=true;overview.activate();loadSystem();checkApple();}else active=next;},lock(){hub.lock();overview.lock();epoch++;active=false;loading=false;appleLoading=false;copying=false;authorized=false;last=null;for(const state of Object.values(listState)){state.open=false;state.query='';}editor.lock();clearApple();$('#system-metrics').replaceChildren();$('#system-cpu-chart').replaceChildren();$('#system-status').textContent='Sign in to view your computer.';$('#system-refresh').disabled=false;$('#icloud-load').disabled=false;$('#icloud-email').value='';appleState({connected:false});},loadSystem};
}
