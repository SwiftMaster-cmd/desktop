import {paginateText,packPageHeights} from '../../src/presence-pagination.mjs';
export function mountPresenceLayout(){
 const dialog=document.querySelector('#presence-sheet'),body=document.querySelector('#presence-sheet-body'),nav=document.querySelector('#presence-pages'),previous=document.querySelector('#presence-previous'),next=document.querySelector('#presence-next'),counter=document.querySelector('#presence-page-count');
 const originals=new WeakMap();let pages=[],index=0,frame=0,working=false;
 function visible(page){const selected=new Set(page);for(const node of pages.flat()){if(selected.has(node)){node.hidden=false;delete node.dataset.fitHidden;}else{node.hidden=true;node.dataset.fitHidden='true';}}previous.disabled=index===0;next.disabled=index>=pages.length-1;counter.textContent=`${index+1} / ${Math.max(1,pages.length)}`;body.scrollTop=0;body.scrollLeft=0;}
 previous.onclick=()=>{if(index>0)visible(pages[--index]);};next.onclick=()=>{if(index<pages.length-1)visible(pages[++index]);};
 const height=node=>{const css=getComputedStyle(node);return node.getBoundingClientRect().height+(parseFloat(css.marginTop)||0)+(parseFloat(css.marginBottom)||0);};
 function restore(){for(const node of body.querySelectorAll('[data-fit-hidden]')){node.hidden=false;delete node.dataset.fitHidden;}for(const node of body.querySelectorAll('[data-fit-split]')){if(node.querySelector('.fit-text-part'))node.textContent=originals.get(node)??node.textContent;delete node.dataset.fitSplit;}for(const node of body.querySelectorAll('.fit-flow-group'))node.classList.remove('fit-flow-group');}
 function collect(node,room,flow){
  const accept=nodes=>{for(const n of nodes){const h=height(n);if(flow.used&&flow.used+h>room)flow.used=0;flow.used+=h;}return nodes;};
  if(node.hidden||getComputedStyle(node).display==='none')return [];
  if(!node.textContent.trim()&&!node.matches('input,select,textarea'))return [];
  if(height(node)<=room)return accept([node]);
  const interactive=node.matches('button,a,input,select,textarea');
  if(!interactive&&!node.children.length&&node.textContent){
   const text=node.textContent,remaining=room-flow.used;originals.set(node,text);const fits=limit=>part=>{node.textContent=part;return height(node)<=limit-8;};const chunks=paginateText(text,fits(room),fits(remaining));node.replaceChildren(...chunks.map(part=>{const span=document.createElement('span');span.className='fit-text-part';span.textContent=part;return span;}));node.dataset.fitSplit='true';node.classList.add('fit-flow-group');return accept([...node.children]);
  }
  if(!interactive){node.classList.add('fit-flow-group');for(const child of [...node.childNodes])if(child.nodeType===Node.TEXT_NODE&&child.textContent.trim()){const span=document.createElement('span');span.textContent=child.textContent;child.replaceWith(span);}return [...node.children].flatMap(child=>collect(child,room,flow));}
  return accept([node]);
 }
 const mutations=new MutationObserver(()=>schedule());
 function layout(){frame=0;if(working||!dialog.open)return;working=true;mutations.disconnect();try{
  restore();nav.hidden=false;const room=body.clientHeight,focus=document.activeElement,flow={used:0};const atoms=[...body.children].flatMap(n=>collect(n,room,flow));pages=packPageHeights(atoms.map(height),room).map(ids=>ids.map(i=>atoms[i]));const focused=pages.findIndex(page=>page.some(n=>n===focus||n.contains(focus)));index=focused>=0?focused:Math.min(index,pages.length-1);visible(pages[index]);
 }catch{counter.textContent='More room needed';previous.disabled=next.disabled=true;/* Preserve original content rather than discard an unmeasurable source. */}finally{mutations.observe(body,{childList:true,characterData:true,subtree:true});working=false;}}
 function schedule(){if(!frame)frame=requestAnimationFrame(layout);}
 function viewport(){const v=window.visualViewport,h=Math.round(v?.height??innerHeight);document.documentElement.style.setProperty('--presence-height',h+'px');document.documentElement.style.setProperty('--presence-top',Math.round(v?.offsetTop??0)+'px');document.body.classList.toggle('presence-compact',h<740);document.body.classList.toggle('presence-short',h<600);document.body.classList.toggle('presence-landscape',innerWidth>h*1.4);document.body.classList.toggle('keyboard-open',Boolean(v&&innerHeight-v.height>100&&document.activeElement?.matches('input,textarea,select')));schedule();}
 mutations.observe(body,{childList:true,characterData:true,subtree:true});const resize=new ResizeObserver(schedule);resize.observe(body);window.addEventListener('resize',viewport);window.visualViewport?.addEventListener('resize',viewport);window.visualViewport?.addEventListener('scroll',viewport);document.addEventListener('focusin',viewport);document.addEventListener('focusout',()=>requestAnimationFrame(viewport));document.fonts?.ready.then(schedule);
 for(const type of ['gesturestart','gesturechange'])document.addEventListener(type,event=>event.preventDefault(),{passive:false});document.addEventListener('touchmove',event=>{if(event.touches.length>1)event.preventDefault();},{passive:false});
 viewport();return {refresh:schedule,last(){index=Number.MAX_SAFE_INTEGER;schedule();},reset(){index=0;pages=[];counter.textContent='1 / 1';previous.disabled=next.disabled=true;schedule();},showElement(element){const page=pages.findIndex(rows=>rows.some(n=>n===element||n.contains(element)));if(page>=0){index=page;visible(pages[index]);}}};
}
