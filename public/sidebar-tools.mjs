const key='desktop.sidebar-tools.v1',mime='application/x-desktop-tool';
export function mountSidebarTools({getTools,navigate,icon,toast,onChange}){
 const sidebar=document.querySelector('#sidebar'),nav=sidebar.querySelector('.main-nav'),toolsArea=document.querySelector('#tools-screen'),allTools=nav.querySelector('[data-view="tools"]');
 const fixed=new Map([...nav.querySelectorAll('[data-view]')].filter(b=>['notes','reminders','contacts'].includes(b.dataset.view)).map(b=>[b.dataset.view,b]));
 const pins=document.createElement('div');pins.className='sidebar-tool-pins';nav.insertBefore(pins,allTools);
 const hint=document.createElement('p');hint.className='sidebar-drop-hint';hint.textContent='Drop to pin tool';nav.insertBefore(hint,allTools);let current=null,dragging=null,suppressClick=false;
 function allowed(){return new Map(getTools().map(t=>[t.view,t]));}
 function read(){try{const value=JSON.parse(localStorage.getItem(key));if(Array.isArray(value))return [...new Set(value)].filter(v=>typeof v==='string'&&allowed().has(v));}catch{}return ['notes','reminders','contacts'].filter(v=>allowed().has(v));}
 function list(){return current??=read();}
 function set(view,pin){if(!allowed().has(view))return;const next=pin?[...new Set([...list(),view])]:list().filter(v=>v!==view);if(JSON.stringify(next)===JSON.stringify(list()))return;current=next;try{localStorage.setItem(key,JSON.stringify(next));}catch{toast('Sidebar updated for this session; this browser could not save it.');}render();onChange();toast(pin?'Pinned to sidebar':'Removed from sidebar');}
 function draggable(button,view,origin){button.draggable=true;button.dataset.sidebarTool=view;button.dataset.dragOrigin=origin;button.title=origin==='sidebar'?'Drag to All tools to remove from sidebar':'Drag to the sidebar to pin';}
 function render(){const catalog=allowed();const selected=list();for(const [view,b]of fixed){b.hidden=!selected.includes(view);draggable(b,view,'sidebar');}
 pins.replaceChildren();for(const view of selected){if(fixed.has(view)||!catalog.has(view))continue;const tool=catalog.get(view),b=document.createElement('button');b.className='nav-item';b.dataset.view=view;b.innerHTML=icon(tool.icon);const text=document.createElement('span');text.textContent=tool.name;b.append(text);draggable(b,view,'sidebar');pins.append(b);}
 for(const button of document.querySelectorAll('[data-pin-tool]')){const pinned=selected.includes(button.dataset.pinTool);button.textContent=pinned?'Unpin from sidebar':'Pin to sidebar';button.setAttribute('aria-pressed',String(pinned));}
 }
 function finish(){dragging=null;sidebar.classList.remove('tool-drag-active','tool-drop-over');toolsArea.classList.remove('tool-drop-over');allTools.classList.remove('tool-drop-over');}
 document.addEventListener('dragstart',e=>{const source=e.target.closest('[data-sidebar-tool]');if(!source||!allowed().has(source.dataset.sidebarTool)||!e.dataTransfer)return;dragging={view:source.dataset.sidebarTool,origin:source.dataset.dragOrigin};e.dataTransfer.setData(mime,JSON.stringify(dragging));e.dataTransfer.effectAllowed='copyMove';sidebar.classList.add('tool-drag-active');});
 document.addEventListener('dragend',()=>{suppressClick=true;setTimeout(()=>suppressClick=false,0);finish();});
 document.addEventListener('click',e=>{if(suppressClick&&e.target.closest('[data-sidebar-tool]')){e.preventDefault();e.stopImmediatePropagation();}},true);
 const accepts=e=>dragging&&e.dataTransfer&&Array.from(e.dataTransfer.types).includes(mime);
 function zone(target,remove){target.addEventListener('dragover',e=>{if(!accepts(e)||remove&&dragging.origin!=='sidebar')return;e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect=remove?'move':'copy';target.classList.add('tool-drop-over');});target.addEventListener('dragleave',e=>{if(!target.contains(e.relatedTarget))target.classList.remove('tool-drop-over');});target.addEventListener('drop',e=>{if(!accepts(e)||remove&&dragging.origin!=='sidebar')return;e.preventDefault();e.stopPropagation();const {view}=dragging;finish();set(view,!remove);});}
 zone(sidebar,false);zone(toolsArea,true);zone(allTools,true);
 window.addEventListener('storage',e=>{if(e.key===key){current=null;render();onChange();}});
 return {render,decorateTile(button,tool){draggable(button,tool.view,'tools');},pinButton(tool){const b=document.createElement('button');b.type='button';b.className='tool-pin-button';b.dataset.pinTool=tool.view;b.textContent=list().includes(tool.view)?'Unpin from sidebar':'Pin to sidebar';b.setAttribute('aria-label','Toggle '+tool.name+' sidebar pin');b.setAttribute('aria-pressed',String(list().includes(tool.view)));b.onclick=()=>set(tool.view,!list().includes(tool.view));return b;}};
}
