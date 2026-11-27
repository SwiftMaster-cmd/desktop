const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const pretty=s=>s.replace(/[_-]/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());
const when=s=>s?new Date(s).toLocaleString():'Not yet';
const detail=(title,content,key=title)=>{const d=el('details',undefined,'finance-detail');d.dataset.disclosure=key;d.append(el('summary',title),content);return d;};
function dataView(value,depth=0,path="data"){
 if(value===null||typeof value!=='object')return el('span',value===null?'Not supplied':String(value));
 if(!Array.isArray(value)&&Object.keys(value).length===1&&Array.isArray(Object.values(value)[0]))return dataView(Object.values(value)[0],depth+1,path);
 const box=el('div',undefined,'finance-values');
 const entries=Array.isArray(value)?value.map((v,i)=>[String(i+1),v]):Object.entries(value);
 if(!entries.length)box.append(el('p','No records returned by this source.','muted'));
 for(const [key,v]of entries){
  if(v&&typeof v==='object'){box.append(detail(Array.isArray(v)?pretty(key)+' · '+v.length:typeof v.title==='string'?v.title:pretty(key),dataView(v,depth+1,path+"/"+key),path+"/"+key));continue;}
  const row=el('div',undefined,'finance-value');row.append(el('span',pretty(key)),dataView(v,depth+1));box.append(row);
 }
 return box;
}
export function mountOnePay({api,toast}){
 const root=document.querySelector('#finance-screen');let active=false,epoch=0,data=null,busy=false,timer=null,sequence=0;
 const button=(label,fn,primary=false)=>{const b=el('button',label,'button '+(primary?'primary':'secondary'));b.type='button';b.disabled=busy;b.onclick=fn;return b;};
 async function load(){const e=epoch,s=++sequence;try{const result=await api('/api/onepay');if(e!==epoch||s!==sequence)return;data=result;if(active)render();}catch(error){if(e===epoch&&active)root.replaceChildren(el('h1','Finances'),el('p',error.message,'form-error'),button('Retry',load));}}
 async function mutate(action,extra={}){if(busy||!data)return;busy=true;render();const e=epoch;try{await api('/api/onepay',{method:'POST',body:{action,args:{accountScope:data.accountScope,expectedVersion:data.version,requestId:crypto.randomUUID(),...extra}}});if(epoch===e){toast(action==='request_onepay_refresh'?'Refresh requested. The Linux worker checks every minute.':'Sync preference saved.');await load();}}catch(error){if(e===epoch)toast(error.message);}finally{busy=false;if(active&&e===epoch)render();}}
 function render(){
  const open=new Set([...root.querySelectorAll("details[open]")].map(d=>d.dataset.disclosure));
  root.replaceChildren();const header=el('header',undefined,'dev-header');header.append(el('p','ONEPAY · PRIVATE · READ ONLY','eyebrow'),el('h1','Finances'),el('p','Your financial data, together in your Desktop.'));
  if(!data){root.append(header,el('p','Loading OnePay…'));return;}
  const actions=el('div',undefined,'dev-actions');const refresh=button('Request refresh',()=>mutate('request_onepay_refresh'),true);refresh.disabled=busy||!data.enabled;actions.append(refresh,button('Check status',load));header.append(actions);root.append(header);
  const status=el('section',undefined,'dev-panel');status.append(el('h2',!data.enabled?'Sync paused':data.lastSyncAt?(Object.values(data.sources??{}).some(s=>s.status==='available')?'OnePay connected':'OnePay needs attention'):'Waiting for Linux sync'),el('p','Last sync attempt · '+when(data.lastSyncAt)));
  const sources=Object.entries(data.snapshots??{}),good=sources.filter(([,s])=>s.status==='available').length;
  status.append(el('p',sources.length?good+' of '+sources.length+' sources available. '+(sources.some(([,s])=>s.stale)?'Some sources have no recent successful read.':''):'No snapshot has been published yet.'));
  if(data.refreshRequestedAt&&(!data.lastSyncAt||data.refreshRequestedAt>data.lastSyncAt))status.append(el('p','Refresh requested · waiting for the Linux worker.'));
  if(Object.values(data.sources??{}).some(s=>s.failureReason==='reauthorize'))status.append(el('p','Reconnect OnePay in your Linux Codex client. Its login refresh failed; the site has retained any earlier data.','form-error'));
  root.append(status);
  for(const [id,source]of sources){const card=el('section',undefined,'dev-panel finance-source');card.append(el('h2',source.title),el('p',(source.status==='available'?'Available':source.data!==null?'Unavailable · last known data retained':'Unavailable · no saved data')+(source.stale?' · stale':'')),el('p','Last successful read · '+when(source.lastSuccessAt),'muted'),el('p',source.coverage,'muted'));
   if(id==='accounts')card.append(el('p','Amounts retain OnePay’s original representation; currency and units may not be specified.','muted'));
   if(source.data!==null)card.append(detail(id==='accounts'?'View accounts':'View details',dataView(source.data,0,id),id));
   if(source.status!=='available'&&source.failureReason!=='reauthorize')card.append(el('p',source.notice,'form-error'));root.append(card);
  }
  const settings=el('div');settings.append(el('p',data.notice),button(data.enabled?'Pause OnePay sync':'Resume OnePay sync',()=>mutate('configure_onepay_sync',{enabled:!data.enabled})),el('p','Pausing prevents new snapshots. It retains your saved data. No payments, trades or card credentials are accessed.','muted'));
  const receipts=el('div');for(const r of data.receipts??[])receipts.append(el('p',when(r.finishedAt)+' · '+Object.values(r.statuses).filter(s=>s==='available').length+'/5 sources · version '+r.version));settings.append(detail('Recent sync receipts',receipts));root.append(detail('Sync controls & privacy',settings));for(const d of root.querySelectorAll('details'))d.open=open.has(d.dataset.disclosure);
 }
 return {start(){},setView(view){active=view==='finance';root.hidden=!active;clearInterval(timer);timer=null;if(active){render();load();timer=setInterval(load,30000);}},lock(){epoch++;sequence++;data=null;active=false;busy=false;clearInterval(timer);timer=null;root.replaceChildren();root.hidden=true;}};
}
