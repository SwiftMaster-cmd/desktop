const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
function mountUIRegistry(root,api,navigate){
 const panel=el('details',null,'integration-card');panel.id='ui-registry-panel';panel.append(el('summary','UI pages & components'));
 const intro=el('p','Inspect the real pages and controls the connector can reference. Choose a page to see its route, dependencies and related backend actions.');
 const status=el('p',null,'muted');status.setAttribute('role','status');
 const label=el('label','Registered page');label.htmlFor='ui-registry-page';
 const select=el('select');select.id='ui-registry-page';select.disabled=true;
 const detail=el('div');detail.id='ui-registry-detail';
 const retry=el('button','Retry registry','button secondary');retry.hidden=true;
 let pages=[],loaded=false,loading=false;
 function show(){
  const page=pages.find(page=>page.id===select.value);detail.replaceChildren();if(!page)return;
  detail.append(el('h3',page.title),el('p',page.purpose),el('p',`${page.id} · ${page.route}`,'ui-registry-reference'));
  const open=el('button','Open '+page.title,'button secondary');open.onclick=()=>navigate(page.view);detail.append(open);
  for(const [title,items] of [
   ['Controls',page.components.map(c=>`${c.id} (${c.selector}) — ${c.purpose}. ${c.availability}.`)],
   ['Related backend actions',page.actions.map(a=>`${a.name} · ${a.readOnly?'Read':'Write'} · ${a.association}. Use ${a.schemaTool} for inputs.`)],
   ['Dependencies',page.dependencies],
   ['Navigation',[`Parent: ${page.parentPageId??'Top level'}`,`Links: ${page.navigationPageIds.join(', ')}`]],
   ['Responsive behavior',Object.values(page.responsive)]
  ]){const section=el('details');section.append(el('summary',`${title} · ${items.length}`));const list=el('ul');for(const item of items)list.append(el('li',item));if(!items.length)list.append(el('li','No related connector actions are registered.'));section.append(list);detail.append(section);}
  if(page.sharedComponentNotice)detail.append(el('p',page.sharedComponentNotice,'muted'));
 }
 async function load(){if(loading)return;loading=true;status.textContent='Loading registered UI…';retry.hidden=true;try{
  const data=await api('/api/integration/ui');pages=data.pages;select.replaceChildren(...pages.map(page=>{const option=el('option',page.title);option.value=page.id;return option;}));select.value='ui.page.integration';select.disabled=false;
  status.textContent=`${pages.length} registered pages. ${data.disclosure}`;show();loaded=true;
 }catch(error){status.textContent=error.message;retry.hidden=false;}finally{loading=false;}}
 select.onchange=show;retry.onclick=load;panel.addEventListener('toggle',()=>{if(panel.open&&!loaded)load();});panel.append(intro,status,label,select,detail,retry);root.append(panel);
}
export function mountIntegration({api,navigate}){
 const root=document.querySelector('#integration-screen');let loaded=false,loading=false;
 async function load(){if(loading)return;loading=true;root.replaceChildren(el('h1','Integration'),el('p','Loading implementation status…'));try{
 const data=await api('/api/integration');root.replaceChildren(el('p','BUILDING CONTINUITY','eyebrow'),el('h1','Integration'),el('p',data.objective));
 const available=data.apis.filter(a=>a.status==='available').length;
 root.append(el('p',`${available} of ${data.apis.length} proposed APIs available · ${data.modules.filter(m=>m.status==='available').length} of ${data.modules.length} proposed modules available`,'integration-summary'),el('p',data.connectionNotice,'muted'));
 const actions=el('div',null,'foundation-read-actions');for(const [label,view] of [['Development','development'],['Connections','connections'],['Foundations','foundations'],['Analytics','analytics']]){const b=el('button',label,'button secondary');b.onclick=()=>navigate(view);actions.append(b);}const refresh=el('button','Refresh status','button secondary');refresh.onclick=load;actions.append(refresh);root.append(actions);
 root.append(el('h2','Implementation focus'),el('p','Living Context is available with user oversight and context-only change tracking. Shared Inbox and the unified Activity Stream remain planned.'));
 const grid=el('div',null,'integration-grid');for(const m of data.modules){const card=el('details',null,'integration-card');const summary=el('summary',`${m.name} · ${m.status==='available'?'Available':'Planned'}`);card.append(summary,el('p',m.purpose),el('p',m.detail),el('p','Records: '+m.entities.join(', ')));grid.append(card);}root.append(grid);
 const apis=el('details',null,'integration-card');apis.append(el('summary','Proposed API progress'));for(const a of data.apis)apis.append(el('p',`${a.name} · ${a.status==='available'?'Available':'Planned'} — ${a.purpose}`));root.append(apis);
 const gap=el('details',null,'integration-card');gap.append(el('summary','Priorities & remaining gaps'));for(const g of data.gaps)gap.append(el('p',`${g.priority.toUpperCase()}: ${g.need}`));root.append(gap);
 mountUIRegistry(root,api,navigate);
 const schemas=el('details',null,'integration-card');schemas.append(el('summary',`Live tool schemas · ${data.tools.length} actions`));const select=el('select');select.setAttribute('aria-label','Tool schema');for(const t of data.tools){const o=el('option',t.name);o.value=t.name;select.append(o);}const pre=el('pre');const show=async()=>{pre.textContent='Loading schema…';try{pre.textContent=JSON.stringify(await api('/api/integration/schema?tool='+encodeURIComponent(select.value)),null,2);}catch(e){pre.textContent=e.message;}};select.onchange=show;schemas.addEventListener('toggle',()=>{if(schemas.open&&!pre.textContent)show();});schemas.append(select,pre);root.append(schemas);
 for(const [title,items] of [['Limits & setup',data.limitations],['Authority & review',data.guardrails]]){const d=el('details',null,'integration-card');d.append(el('summary',title));const list=el('ul');for(const item of items)list.append(el('li',item));d.append(list);root.append(d);}
 root.append(el('p',`Source: ${data.source.title} · ${data.source.date}. The uploaded document is a proposal; the status above is derived from this deployment’s tools. Refreshing checks implementation, not provider authorization.`,'muted'));loaded=true;
 }catch(e){root.replaceChildren(el('h1','Integration'),el('p',e.message));const retry=el('button','Retry','button secondary');retry.onclick=load;root.append(retry);}finally{loading=false;}}
 return {setView(view){root.hidden=view!=='integration';if(view==='integration'&&!loaded)load();}};
}
