const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
export function mountConnections({api,toast}){
 const $=s=>document.querySelector(s);let active=false,epoch=0,loading=false,last=null,appleData=null;
 const selectedContacts=new Set(),selectedEvents=new Set();
 const bytes=n=>{const g=n/1024**3;return g<1?(n/1024**2).toFixed(0)+' MB':g.toFixed(1)+' GB';};
 function clearApple(){appleData=null;selectedContacts.clear();selectedEvents.clear();$('#icloud-results').replaceChildren();$('#icloud-password').value='';}
 function ageStatus(){if(!last)return;const age=Math.max(0,Math.floor((Date.now()-Date.parse(last.receivedAt))/1000));$('#system-status').textContent=(age<90?'Live':'Stale — computer offline or reporter stopped')+(age<90?` · Last received ${age}s ago`:' · Last received '+new Date(last.receivedAt).toLocaleString());$('#system-status').dataset.live=String(age<90);}
 async function loadSystem(){
  if(loading)return;loading=true;const generation=epoch;$('#system-refresh').disabled=true;
  try{
   const result=await api('/api/system-report');if(generation!==epoch)return;last=result.latest;
   const target=$('#system-metrics');target.replaceChildren();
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
  }catch(error){if(generation===epoch)$('#system-status').textContent='Report check failed. '+error.message+(last?' Last displayed report: '+new Date(last.receivedAt).toLocaleString():'');}
  finally{if(generation===epoch){loading=false;$('#system-refresh').disabled=false;}}
 }
 function appleState(result){
  $('#icloud-status').textContent=result.connected?`Authorized for Calendar & Contacts · Read-only · Last verified ${new Date(result.verifiedAt??result.checkedAt).toLocaleString()}`:'Not connected. Authorize iCloud below.';
  $('#icloud-form').hidden=result.connected;$('#icloud-controls').hidden=!result.connected;
  $('#settings-apple-preview').textContent=result.connected?'Calendar & Contacts authorized':'Website sync not connected';
 }
 async function checkApple(){const generation=epoch;try{const result=await api('/api/icloud');if(generation===epoch)appleState(result);}catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message;}}
 $('#system-refresh').onclick=loadSystem;
 $('#icloud-form').onsubmit=async event=>{
  event.preventDefault();const button=$('#icloud-connect');if(button.disabled)return;button.disabled=true;$('#icloud-status').textContent='Verifying Calendar & Contacts access…';const generation=epoch;
  try{const result=await api('/api/icloud',{method:'POST',body:JSON.stringify({username:$('#icloud-email').value.trim(),password:$('#icloud-password').value.trim()})});if(generation===epoch){appleState(result);toast('iCloud access verified. Select Load iCloud data to view it.');}}
  catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message;}
  finally{$('#icloud-password').value='';button.disabled=false;}
 };
 $('#icloud-disconnect').onclick=async()=>{
  const b=$('#icloud-disconnect');b.disabled=true;const generation=epoch;
  try{await api('/api/icloud',{method:'DELETE'});if(generation===epoch){clearApple();appleState({connected:false});toast('Website iCloud credentials removed. Existing desktop copies remain.');}}
  catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message;}finally{b.disabled=false;}
 };
 $('#icloud-load').onclick=async()=>{
  const b=$('#icloud-load');b.disabled=true;$('#icloud-status').textContent='Reading iCloud. This may take a moment…';const generation=epoch;
  try{const result=await api('/api/icloud/refresh',{method:'POST',body:'{}'});if(generation!==epoch)return;clearApple();appleData=result;appleState(result);renderApple();}
  catch(error){if(generation===epoch)$('#icloud-status').textContent=error.message+(appleData?' Previously loaded data is stale.':'');}finally{b.disabled=false;}
 };
 function renderApple(){
  const root=$('#icloud-results');root.replaceChildren();if(!appleData)return;
  root.append(el('p','muted',`Loaded ${new Date(appleData.checkedAt).toLocaleString()}. Calendar window: now through ${new Date(appleData.rangeEnd).toLocaleDateString()}. Preview is limited to 500 events and 500 contacts across up to 8 calendars and 3 address books.`));
  const list=(key,label,selection)=>{
   const details=el('details','icloud-list');details.append(el('summary','',`${label} · ${appleData[key].length}`));const filter=el('input');filter.type='search';filter.placeholder='Search '+label.toLowerCase();filter.setAttribute('aria-label','Search iCloud '+label.toLowerCase());details.append(filter);const rows=el('div');details.append(rows);const copy=el('button','button secondary','Copy selected to desktop');const count=el('p','muted','None selected');copy.disabled=true;
   const paint=()=>{
    rows.replaceChildren();const matches=appleData[key].map((r,i)=>({r,i})).filter(({r})=>(r.displayName??r.title).toLowerCase().includes(filter.value.toLowerCase()));
    for(const {r,i}of matches.slice(0,30)){
     const row=el('label','icloud-preview-row');const text=el('span','',r.displayName??r.title);
     if(key==='contacts'||r.importable){const check=el('input');check.type='checkbox';check.checked=selection.has(i);check.onchange=()=>{check.checked?selection.add(i):selection.delete(i);count.textContent=selection.size+' selected';copy.disabled=!selection.size;};row.append(check);}
     row.append(text);if(key==='events')row.append(el('small','muted',r.startText+(r.allDay?' · All day':!r.importable?' · Source series / timezone · view only':'')));else row.append(el('small','muted',[r.email,r.phone].filter(Boolean).join(' · ')));rows.append(row);
    }
    rows.append(el('p','muted',`Showing ${Math.min(30,matches.length)} of ${matches.length} matches. Search to find more.`));
   };filter.oninput=paint;paint();
   copy.onclick=async()=>{
    copy.disabled=true;const generation=epoch;let imported=0;
    try{
     const chosen=[...selection].map(i=>appleData[key][i]);
     if(key==='contacts'){const result=await api('/api/contacts/import',{method:'POST',body:JSON.stringify({contacts:chosen})});imported=result.imported;}
     else{
      const {events}=await api('/api/organizer');const identities=new Set(events.map(e=>`${e.title}|${e.startAt}|${e.endAt}`));
      for(const event of chosen){if(generation!==epoch)return;const id=`${event.title}|${event.startAt}|${event.endAt}`;if(identities.has(id))continue;
       await api('/api/events',{method:'POST',body:JSON.stringify({title:event.title,startAt:event.startAt,endAt:event.endAt,timeZone:'UTC',location:event.location,details:'Copied from iCloud. Changes here do not sync back.\n\n'+event.details})});identities.add(id);imported++;
      }
     }
     if(generation===epoch){selection.clear();count.textContent=`${imported} copied. Existing matches skipped. Copies do not sync changes back to iCloud.`;paint();toast('Desktop copies saved.');}
    }catch(error){if(generation===epoch)count.textContent=`${imported} copied before the error. ${error.message} Refresh the desktop before retrying.`;}finally{copy.disabled=!selection.size;}
   };details.append(count,copy);root.append(details);
  };
  list('events','Calendar events',selectedEvents);list('contacts','Contacts',selectedContacts);
 }
 const timer=setInterval(()=>{if(active&&!document.hidden)loadSystem();},20000);
 return {setView(view){const next=view==='connections';if(next&&!active){active=true;loadSystem();checkApple();}else active=next;},lock(){epoch++;active=false;loading=false;last=null;clearApple();$('#system-metrics').replaceChildren();$('#system-cpu-chart').replaceChildren();$('#system-status').textContent='Sign in to view your computer.';$('#system-refresh').disabled=false;$('#icloud-email').value='';appleState({connected:false});},loadSystem};
}
