import {bottomNavigationKey,maxBottomTools,normalizeBottomTools,moveBottomTool,activeBottomTool} from '../src/bottom-navigation.mjs';
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
export function mountBottomNavigation({getTools,icon,toast}){
 const nav=document.querySelector('#mobile-nav'),manager=document.querySelector('#bottom-bar-customizer');
 let current=null,view='home',noteViews=[],signature='',saveWarning='';
 const catalog=()=>new Map(getTools().map(t=>[t.view,t]));
 function list(){if(current!==null)return current;let saved;try{saved=JSON.parse(localStorage.getItem(bottomNavigationKey));}catch{}return current=normalizeBottomTools(saved,catalog().keys());}
 function button(text,action,label){const b=el('button',text,'button secondary');b.type='button';if(label)b.setAttribute('aria-label',label);b.onclick=action;return b;}
 function save(next,focus){current=normalizeBottomTools(next,catalog().keys());saveWarning='';try{localStorage.setItem(bottomNavigationKey,JSON.stringify(current));}catch{saveWarning='Updated for this session; this browser could not save your bottom bar.';toast(saveWarning);}signature='';render(view,noteViews);if(focus){const target=manager.querySelector(focus);(target?.disabled?target.closest('li')?.querySelector('button:not(:disabled)'):target)?.focus();}}
 function toggle(tool){const selected=list();if(selected.includes(tool.view)){save(selected.filter(v=>v!==tool.view));toast('Removed '+tool.name+' from bottom bar');}
 else{if(selected.length>=maxBottomTools){toast('Your bottom bar is full. Remove a shortcut above to add another.');return;}save([...selected,tool.view]);toast('Added '+tool.name+' to bottom bar');}}
 function renderManager(tools){
 const open=manager.querySelector('details')?.open??false;
 manager.replaceChildren(el('p','MAKE IT YOURS','eyebrow'),el('h2','Your bottom bar'),el('p','Choose up to three shortcuts using the buttons below. Home and Tools stay available.','muted'));
 const options=el('details',undefined,'bottom-bar-options');options.open=open;options.append(el('summary','Manage shortcuts · '+list().length+' of '+maxBottomTools));
 const listElement=el('ol',undefined,'bottom-tool-order');
 list().forEach((id,index)=>{const tool=tools.get(id);if(!tool)return;const row=el('li');const name=el('span',tool.name,'bottom-pinned-name');const controls=el('div',undefined,'bottom-tool-controls');
 const earlier=button('Earlier',()=>save(moveBottomTool(list(),id,-1),'[data-move-tool="'+id+'"]'),'Move '+tool.name+' earlier');earlier.dataset.moveTool=id;earlier.disabled=index===0;
 const later=button('Later',()=>save(moveBottomTool(list(),id,1),'[data-move-tool="'+id+'"]'),'Move '+tool.name+' later');later.disabled=index===list().length-1;
 const remove=button('Remove',()=>{save(list().filter(v=>v!==id));document.querySelector('[data-bottom-tool="'+id+'"]')?.focus();},'Remove '+tool.name+' from bottom bar');controls.append(earlier,later,remove);row.append(name,controls);listElement.append(row);});
 if(list().length)options.append(listElement);else options.append(el('p','No extra shortcuts yet. Pick the tools you use most.','bottom-empty'));manager.append(options);
 const status=el('p',saveWarning||'Saved on this device','bottom-nav-status');status.setAttribute('role','status');manager.append(status);
 }
 function updateButtons(){const selected=list();for(const b of document.querySelectorAll('[data-bottom-tool]')){const pinned=selected.includes(b.dataset.bottomTool),tool=catalog().get(b.dataset.bottomTool);b.textContent=pinned?'Remove from bar':'Add to bar';b.setAttribute('aria-pressed',String(pinned));b.setAttribute('aria-label',(pinned?'Remove ':'Add ')+(tool?.name??'tool')+(pinned?' from bottom bar':' to bottom bar'));b.classList.toggle('is-pinned',pinned);b.disabled=!pinned&&selected.length>=maxBottomTools;b.title=b.disabled?'Remove a shortcut in Your bottom bar to make room.':'';}}
 function render(nextView=view,nextNoteViews=noteViews){
 view=nextView;noteViews=nextNoteViews;const tools=catalog(),selected=list();const key=JSON.stringify([selected,[...tools].map(([id,t])=>[id,t.name,t.icon])]);
 if(key!==signature){signature=key;nav.replaceChildren();const entries=[{view:'home',name:'Home',icon:'home'},...selected.map(id=>tools.get(id)).filter(Boolean),{view:'tools',name:'Tools',icon:'grid'}];
 for(const tool of entries){const b=el('button');b.type='button';b.dataset.view=tool.view;b.setAttribute('aria-label',tool.name);b.title=tool.name;const mark=el('span');mark.dataset.icon=tool.icon;mark.innerHTML=icon(tool.icon);const shortName=({development:'Dev tools',context:'Context',radar:'Radar',timeline:'Timeline'})[tool.view]??tool.name;b.append(mark,el('span',shortName));nav.append(b);}nav.style.setProperty('--bottom-nav-count',entries.length);renderManager(tools);}
 const active=activeBottomTool(view,selected,noteViews);for(const b of nav.querySelectorAll('[data-view]')){const checked=b.dataset.view===active;b.classList.toggle('active',checked);if(checked)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}updateButtons();
 }
 window.addEventListener('storage',e=>{if(e.key===bottomNavigationKey||e.key===null){current=null;signature='';saveWarning='';render();}});
 render();
 return {render,pinButton(tool){const b=button('',()=>{toggle(tool);b.focus();});b.className='bottom-pin-button';b.dataset.bottomTool=tool.view;const selected=list().includes(tool.view);b.textContent=selected?'Remove from bar':'Add to bar';b.setAttribute('aria-pressed',String(selected));b.setAttribute('aria-label',(selected?'Remove ':'Add ')+tool.name+(selected?' from bottom bar':' to bottom bar'));b.disabled=!selected&&list().length>=maxBottomTools;b.title=b.disabled?'Remove a shortcut in Your bottom bar to make room.':'';return b;}};
}
