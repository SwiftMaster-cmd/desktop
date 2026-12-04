import test from 'node:test';
import assert from 'node:assert/strict';
const {mountCodexChat}=await import(process.env.CODEX_DRAFTS_TEST_MODULE??'../public/codex-chat.mjs');

class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.className='';this.ownText='';this.value='';this.disabled=false;this.hidden=false;this.open=false;this.clientHeight=400;this.events={};this.classList={toggle(){}};}
 append(...items){this.children.push(...items);}replaceChildren(...items){this.children=[...items];this.ownText='';}setAttribute(k,v){this.attributes[k]=String(v);}addEventListener(k,f){this.events[k]=f;}showModal(){this.open=true;}close(){this.open=false;this.events.close?.();}getBoundingClientRect(){return {height:24};}set textContent(v){this.ownText=String(v??'');this.children=[];}get textContent(){return this.ownText+this.children.map(c=>c.textContent).join(' ');}
}
const walk=n=>[n,...n.children.flatMap(walk)],find=(n,tag,text)=>walk(n).find(r=>r.tagName===tag&&(text===undefined||r.textContent===text));
const wait=()=>new Promise(r=>setTimeout(r,1)),until=async fn=>{const end=Date.now()+2000;while(!fn()&&Date.now()<end)await wait();assert.ok(fn(),'controller did not settle');};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
async function fixture(t,{turn,create,history}={}){
 const previous={document:globalThis.document,window:globalThis.window,ResizeObserver:globalThis.ResizeObserver,requestAnimationFrame:globalThis.requestAnimationFrame};
 globalThis.document={createElement:tag=>new Element(tag)};globalThis.window={visualViewport:{addEventListener(){}}};globalThis.ResizeObserver=class{observe(){}};globalThis.requestAnimationFrame=fn=>{setImmediate(fn);return 1;};
 const root=new Element('section'),calls=[],sources=[],sessions=['a','b','c'].map(id=>({id,title:'Conversation '+id,mode:'read-only',cwd:'/synthetic',model:'synthetic'}));let nextId=0;
 const request=async(path,options)=>{calls.push({path,...options});if(path==='/status')return {signedIn:true,models:[],defaultCwd:'/synthetic'};if(path==='/sessions')return {sessions};if(path==='/threads'){const result=create?await create():{session:{id:'created_'+(++nextId),title:'Created',mode:'read-only'}};sessions.push(result.session);return result;}if(path==='/turn')return turn?turn(options.body):{turn:{id:'turn',status:'completed'}};if(path.startsWith('/thread?')){const id=new URL(path,'http://synthetic').searchParams.get('id');return history?history(id):{session:{id,mode:'read-only'},turns:[],pending:[],running:null,nextCursor:null};}throw Error('Unexpected '+path);};
 const ui=mountCodexChat({root,navigate(){},request,subscribe:id=>{const s={id,close(){this.closed=true;},emit(data){this.onmessage?.({data:JSON.stringify({threadId:id,...data})});}};sources.push(s);return s;},pageText:v=>[v]});
 t.after(async()=>{ui.lock();await new Promise(r=>setImmediate(r));Object.assign(globalThis,previous);});
 const input=find(root,'textarea'),form=find(root,'form'),select=walk(root).find(n=>n.attributes['aria-label']==='Codex conversation'),send=find(root,'button','Send');
 const f={root,ui,calls,input,select,send,sources,type(value){input.value=value;input.oninput();},async open(id){select.value=id;select.onchange();await until(()=>!send.disabled);},click(text){const b=find(root,'button',text);assert.ok(b,'missing '+text);if(!b.disabled)b.onclick();},submit(){form.onsubmit({preventDefault(){}});},async ready(){await until(()=>!send.disabled);}};
 ui.setView('codex');await f.ready();return f;
}

test('new and existing conversation drafts stay separate, exact, literal and unsent through repeated switches',async t=>{
 const f=await fixture(t);f.type('  New idea\n<script>literal</script> 😀  ');f.click('New chat');assert.equal(f.input.value,'  New idea\n<script>literal</script> 😀  ');
 await f.open('a');assert.equal(f.input.value,'');f.type('Draft A');await f.open('b');assert.equal(f.input.value,'');f.type('Draft B');
 await f.open('a');assert.equal(f.input.value,'Draft A');assert.match(f.select.textContent,/Conversation b · draft/);assert.match(f.select.textContent,/New conversation · draft/);
 f.click('New chat');assert.equal(f.input.value,'  New idea\n<script>literal</script> 😀  ');await f.open('b');assert.equal(f.input.value,'Draft B');
 assert.equal(f.calls.filter(c=>c.body).length,0);assert.equal(walk(f.root).some(n=>n.tagName==='script'),false);
});
test('typing and clearing update only the matching draft badge, including whitespace drafts',async t=>{
 const f=await fixture(t);await f.open('a');f.type(' ');assert.match(f.select.textContent,/Conversation a · draft/);f.type('');assert.ok(!f.select.textContent.includes('Conversation a · draft'));await f.open('b');f.type('B');await f.open('a');assert.equal(f.input.value,'');assert.match(f.select.textContent,/Conversation b · draft/);assert.equal(f.calls.filter(c=>c.body).length,0);
});
test('reconnect and leaving/returning preserve the selected draft without starting a turn',async t=>{
 const f=await fixture(t);await f.open('a');f.type('A before reconnect');f.click('Reconnect');await f.ready();assert.equal(f.input.value,'A before reconnect');f.ui.setView('claude');f.ui.setView('codex');await f.ready();assert.equal(f.input.value,'A before reconnect');assert.equal(f.calls.filter(c=>c.body).length,0);
});
test('a failed history read does not erase a draft or move another conversation draft',async t=>{
 let fail=false;const f=await fixture(t,{history:id=>{if(fail)throw Error('History unavailable');return {session:{id,mode:'read-only'},turns:[],pending:[],running:null};}});await f.open('a');f.type('A saved locally');await f.open('b');f.type('B local');fail=true;f.select.value='a';f.select.onchange();await until(()=>f.root.textContent.includes('History unavailable'));assert.equal(f.input.value,'A saved locally');fail=false;await f.open('b');assert.equal(f.input.value,'B local');
});
test('new-thread creation moves only the submitted new draft; confirmation clears it while existing drafts survive',async t=>{
 const f=await fixture(t);await f.open('a');f.type('Keep A');f.click('New chat');f.type('  Send new 😀  ');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));await f.ready();assert.equal(f.input.value,'');assert.equal(f.calls.find(c=>c.path==='/turn').body.prompt,'Send new 😀');assert.equal(f.calls.filter(c=>c.path==='/threads').length,1);f.click('New chat');assert.equal(f.input.value,'');await f.open('a');assert.equal(f.input.value,'Keep A');
});
test('failed creation retains the new draft and does not start a turn',async t=>{
 const f=await fixture(t,{create:()=>{throw Error('Cannot create');}});f.type('New unsent');f.submit();await until(()=>f.root.textContent.includes('Cannot create'));assert.equal(f.input.value,'New unsent');await f.open('a');f.click('New chat');assert.equal(f.input.value,'New unsent');assert.equal(f.calls.filter(c=>c.path==='/turn').length,0);
});
test('late new-thread creation after leaving cannot migrate or send the draft in a newer selection',async t=>{
 const held=deferred(),f=await fixture(t,{create:()=>held.promise});f.type('New original');f.submit();await until(()=>f.calls.some(c=>c.path==='/threads'));f.ui.setView('claude');f.ui.setView('codex');await f.ready();await f.open('b');f.type('B newer');held.resolve({session:{id:'late_created',mode:'read-only'}});await wait();assert.equal(f.input.value,'B newer');f.click('New chat');assert.equal(f.input.value,'New original');assert.equal(f.calls.filter(c=>c.path==='/turn').length,0);
});
test('failed, conflicting and uncertain sends retain their exact draft without automatic retry',async t=>{
 for(const kind of ['network','conflict','uncertain'])await t.test(kind,async t=>{const f=await fixture(t,{turn:()=>{if(kind==='uncertain')return {uncertain:true};throw Object.assign(Error('Synthetic '+kind),{status:kind==='conflict'?409:undefined});}});await f.open('a');f.type('  Retain exact\n😀 ');f.submit();await until(()=>!f.input.disabled);assert.equal(f.input.value,'  Retain exact\n😀 ');f.ui.setView('claude');f.ui.setView('codex');await f.ready();assert.equal(f.input.value,'  Retain exact\n😀 ');await f.open('b');f.type('B');await f.open('a');assert.equal(f.input.value,'  Retain exact\n😀 ');assert.equal(f.calls.filter(c=>c.path==='/turn').length,1);});
});
test('a confirmed send clears its exact draft while hidden and on later reactivation',async t=>{
 for(const returned of [false,true])await t.test(String(returned),async t=>{const held=deferred(),f=await fixture(t,{turn:()=>held.promise});await f.open('a');f.type('Submitted A');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));f.ui.setView('claude');if(returned){f.ui.setView('codex');await f.ready();}held.resolve({turn:{id:'confirmed',status:'completed'}});await until(()=>f.input.value==='');if(!returned){f.ui.setView('codex');await f.ready();}assert.equal(f.input.value,'');assert.equal(f.calls.filter(c=>c.path==='/turn').length,1);});
});
test('a late confirmation cannot clear another selected conversation draft',async t=>{
 const held=deferred(),f=await fixture(t,{turn:()=>held.promise});await f.open('a');f.type('Submitted A');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));f.ui.setView('claude');f.ui.setView('codex');await f.ready();await f.open('b');f.type('B newer');held.resolve({turn:{id:'confirmed',status:'completed'}});await wait();assert.equal(f.input.value,'B newer');await f.open('a');assert.equal(f.input.value,'');assert.equal(f.calls.filter(c=>c.path==='/turn').length,1);
});
test('a late confirmation preserves a newer same-conversation edit, including edit then revert',async t=>{
 for(const revert of [false,true])await t.test(String(revert),async t=>{const held=deferred(),f=await fixture(t,{turn:()=>held.promise});await f.open('a');f.type('Submitted A');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));f.ui.setView('claude');f.ui.setView('codex');await f.ready();f.type('A newer draft');if(revert)f.type('Submitted A');held.resolve({turn:{id:'confirmed',status:'completed'}});await wait();assert.equal(f.input.value,revert?'Submitted A':'A newer draft');await f.open('b');await f.open('a');assert.equal(f.input.value,revert?'Submitted A':'A newer draft');assert.equal(f.calls.filter(c=>c.path==='/turn').length,1);});
});
test('new edits in the active pending composer are preserved even when no input event was emitted',async t=>{
 const held=deferred(),f=await fixture(t,{turn:()=>held.promise});await f.open('a');f.type('Original');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));f.input.value='Newer raw field';held.resolve({turn:{id:'confirmed',status:'completed'}});await until(()=>!f.input.disabled);assert.equal(f.input.value,'Newer raw field');
});
test('lock clears all drafts and late send success/errors cannot restore or clear a new identity draft',async t=>{
 for(const fail of [false,true])await t.test(String(fail),async t=>{const held=deferred(),f=await fixture(t,{turn:()=>held.promise});f.type('Old new draft');await f.open('b');f.type('Old B');await f.open('a');f.type('Old A');f.submit();await until(()=>f.calls.some(c=>c.path==='/turn'));f.ui.lock();assert.equal(f.input.value,'');f.ui.setView('codex');await f.ready();f.type('New identity draft');fail?held.reject(Error('Old private failure')):held.resolve({turn:{id:'old',status:'completed'}});await wait();assert.equal(f.input.value,'New identity draft');assert.ok(!f.root.textContent.includes('Old private'));await f.open('b');assert.equal(f.input.value,'');await f.open('a');assert.equal(f.input.value,'');f.click('New chat');assert.equal(f.input.value,'New identity draft');});
});
test('draft capacity fails switching honestly without evicting or sending existing text',async t=>{
 const f=await fixture(t);for(let i=0;i<1001;i++){await f.ui.open('synthetic_'+i);f.type('draft '+i);}await f.ui.open('overflow');f.type('Keep overflow');await f.ui.open('a');assert.equal(f.input.value,'Keep overflow');assert.match(f.root.textContent,/Draft memory is full/);f.type('');await f.open('a');assert.equal(f.input.value,'');await f.ui.open('synthetic_0');assert.equal(f.input.value,'draft 0');assert.equal(f.calls.filter(c=>c.body).length,0);
});
