import test from 'node:test';
import assert from 'node:assert/strict';
import {mountContext} from '../public/living-context.mjs';
import {mountSharedInbox} from '../public/shared-inbox.mjs';
import {sharedInboxPage} from '../src/shared-inbox.mjs';
import {integrationSnapshot} from '../src/integration.mjs';

class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.events={};this.value='';this.text='';this.open=false;this.hidden=false;this.disabled=false;}
 append(...nodes){for(const n of nodes){if(n.parentElement)n.parentElement.children=n.parentElement.children.filter(c=>c!==n);n.parentElement=this;this.children.push(n);}}
 prepend(node){this.insertBefore(node,this.children[0]);}
 insertBefore(node,before){if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(c=>c!==node);node.parentElement=this;const i=this.children.indexOf(before);this.children.splice(i<0?this.children.length:i,0,node);}
 replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];this.text='';this.append(...nodes);}
 setAttribute(k,v){this.attributes[k]=String(v);}addEventListener(k,fn){(this.events[k]??=[]).push(fn);}dispatch(k,event={}){for(const fn of this.events[k]??[])fn(event);}
 close(){const was=this.open;this.open=false;if(was)this.dispatch('close');}showModal(){this.open=true;}focus(){}
 set textContent(v){this.replaceChildren();this.text=String(v??'');}get textContent(){return this.text+this.children.map(n=>n.textContent).join(' ');}
 querySelector(s){return walk(this).find(n=>s.startsWith('#')?n.id===s.slice(1):n.tagName===s);}
}
const walk=n=>[n,...n.children.flatMap(walk)],flush=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};};
const record=(id,version=3)=>({id,title:'Current <script>literal</script> '+id,summary:'Fresh source wording '+version,details:'Current full details',category:'preferences',importance:'medium',confidence:'low',knowledgeType:'inference',reviewStatus:'disputed',userLocked:true,status:'active',version,source:{type:'conversation',reference:'synthetic:discussion'},tags:[],relatedRecords:[]});
async function fixture(t,onRead){
 const previous=globalThis.document,body=new Element('body'),root=new Element('section'),calls=[],toasts=[];body.append(root);
 globalThis.document={body,addEventListener(){},createElement:tag=>new Element(tag),querySelector:()=>root};t.after(()=>globalThis.document=previous);
 const sources=[{module:'livingContext',records:{first:record('first',2),second:record('second',2)}},{module:'foundations',records:{principle:{id:'principle',title:'Foundation source',text:'Saved wording',status:'current',version:2,reviewStatus:'disputed'}}},{module:'intelligence',records:{idea:{id:'idea',title:'Intelligence source',summary:'Saved hypothesis',status:'active',version:2,review_status:'unconfirmed'}}}];
 const listing=await sharedInboxPage(sources,{}, {scope:'synthetic-owner',now:'2026-12-04T01:00:00Z'});
 for(const row of listing.records){row.readAction={name:'execute_arbitrary',arguments:{url:'https://untrusted.invalid'}};row.url='https://untrusted.invalid';}
 const api=async(path,options)=>{assert.equal(options,undefined,'source navigation must perform reads only');const u=new URL(path,'https://synthetic.test'),action=u.searchParams.get('action'),args=JSON.parse(u.searchParams.get('args')??'{}');calls.push({path,action,args});
  if(action==='get_shared_inbox')return structuredClone(listing);
  if(action==='get_context_record')return onRead?onRead(args.recordId,calls.filter(c=>c.action===action).length):{record:record(args.recordId)};
  if(action==='get_context_history')return {record:record(args.recordId),revisions:[record(args.recordId,1)],nextCursor:null};
  if(u.pathname==='/api/intelligence')return {sections:[],mode:'auto',effectiveMode:'reflect'};
  return {records:[],hasMore:false,nextCursor:null};
 };
 const interval=globalThis.setInterval;let ui;try{globalThis.setInterval=()=>0;ui=mountContext({api,toast:text=>toasts.push(text),navigate(){throw Error('No external navigation expected');}});}finally{globalThis.setInterval=interval;}
 const buttons=(text,within=body)=>walk(within).filter(n=>n.tagName==='button'&&n.textContent===text),click=(text,index=0,within=body)=>{const b=buttons(text,within)[index];assert.ok(b,'missing '+text);return b.onclick();};
 ui.setView('context');click('Context records');await flush();const inbox=walk(root).find(n=>n.id==='shared-inbox-review');inbox.open=true;inbox.dispatch('toggle');await flush();
 const dialog=walk(body).find(n=>n.attributes['aria-label']==='Context record');
 return {ui,api,body,root,inbox,dialog,calls,toasts,buttons,click};
}

test('mounted Inbox offers only Context controls and opens the fresh original source before Correct, with zero writes',async t=>{
 const f=await fixture(t);assert.equal(f.buttons('Open Context controls').length,2);
 const sourceIds=[];for(const b of f.buttons('Open Context controls')){sourceIds.push(b.parentElement.textContent);assert.match(b.parentElement.textContent,/livingContext:/);}
 await f.click('Open Context controls');assert.equal(f.dialog.open,true);
 const id=f.calls.filter(c=>c.action==='get_context_record').at(-1).args.recordId;assert.ok(['first','second'].includes(id));
 assert.match(f.dialog.textContent,/Fresh source wording 3/);assert.match(f.dialog.textContent,/User locked/);assert.match(f.dialog.textContent,/Version: 3/);
 assert.ok(f.buttons('Confirm',f.dialog).length);assert.ok(f.buttons('Correct',f.dialog).length);assert.ok(f.buttons('Dispute',f.dialog).length);
 f.click('Correct',0,f.dialog);const title=walk(f.dialog).find(n=>n.id==='context-title');assert.equal(title.value,record(id).title);assert.ok(f.buttons('Save context',f.dialog).length);
 assert.ok(f.calls.every(c=>c.path.startsWith('/api/')));assert.equal(walk(f.body).some(n=>n.tagName==='script'||n.tagName==='a'),false);
});

test('the standalone read-only panel has no control handoff without an owning source controller',async t=>{
 const f=await fixture(t),panel=mountSharedInbox({api:f.api});panel.setActive(true);panel.element.open=true;panel.element.dispatch('toggle');await flush();
 assert.equal(f.buttons('Open Context controls',panel.element).length,0);
 const info=integrationSnapshot([]).sharedInbox;
 assert.deepEqual(info.websiteReviewPanel.sourceControls,{modules:['livingContext'],freshRead:true,automaticWrites:false});
 assert.equal(info.reviewActionsAvailable,false);assert.equal(info.persistentWorkflowAvailable,false);
});

test('handoff clears a pending original reader; its late content cannot reopen or replace source controls',async t=>{
 const held=deferred(),f=await fixture(t,(id,n)=>n===1?held.promise:{record:record(id)});
 const card=f.buttons('Open Context controls')[0].parentElement,pending=f.click('Read original record',0,card);const reader=walk(f.inbox).find(n=>n.attributes['aria-label']==='Original review source');assert.equal(reader.open,true);assert.match(reader.textContent,/Reading livingContext:/);
 await f.click('Open Context controls');assert.equal(reader.open,false);assert.ok(!reader.textContent.includes('Fresh source wording 1'));assert.equal(f.dialog.open,true);
 held.resolve({record:record('first',1)});await pending;assert.equal(reader.open,false);assert.equal(reader.textContent,'');assert.match(f.dialog.textContent,/Fresh source wording 3/);
});

test('handoff also closes the saved-revisions dialog without restoring or approving a revision',async t=>{
 const f=await fixture(t);await f.click('Read saved revisions',0,f.buttons('Open Context controls')[0].parentElement);const reader=walk(f.inbox).find(n=>n.className?.includes('inbox-revision-reader'));assert.ok(reader);assert.equal(reader.open,true);assert.match(reader.textContent,/Fresh source wording 1/);
 await f.click('Open Context controls');assert.equal(reader.open,false);assert.ok(!reader.textContent.includes('Fresh source wording 1'));assert.equal(f.dialog.open,true);
});

test('newer Context selection owns success/error while the older request cannot replace it or toast',async t=>{
 for(const fail of [false,true])await t.test(String(fail),async t=>{const a=deferred(),b=deferred(),f=await fixture(t,(_id,n)=>n===1?a.promise:b.promise),old=f.ui.openRecord('first'),current=f.ui.openRecord('second');
  fail?a.reject(Error('Old private source failure')):a.resolve({record:record('first')});await old;assert.equal(f.dialog.open,false);assert.deepEqual(f.toasts,[]);
  b.resolve({record:record('second')});await current;assert.equal(f.dialog.open,true);assert.match(f.dialog.textContent,/literal<\/script> second/);assert.ok(!f.dialog.textContent.includes('literal</script> first'));
 });
});

test('closing source controls suppresses another pending selection, including its late failure',async t=>{
 for(const fail of [false,true])await t.test(String(fail),async t=>{const held=deferred(),f=await fixture(t,(id,n)=>n===1?{record:record(id)}:held.promise);await f.ui.openRecord('first');const pending=f.ui.openRecord('second');f.click('Close',0,f.dialog);assert.equal(f.dialog.open,false);fail?held.reject(Error('Closed private failure')):held.resolve({record:record('second')});await pending;assert.equal(f.dialog.open,false);assert.deepEqual(f.toasts,[]);});
});

test('page leave and account lock invalidate old selections even after returning to Context',async t=>{
 for(const change of ['leave','lock'])for(const fail of [false,true])await t.test(change+fail,async t=>{const held=deferred(),f=await fixture(t,()=>held.promise),pending=f.ui.openRecord('first');if(change==='lock')f.ui.lock();else f.ui.setView('notes');f.ui.setView('context');fail?held.reject(Error('Previous private failure')):held.resolve({record:record('first')});await pending;assert.equal(f.dialog.open,false);assert.deepEqual(f.toasts,[]);});
});

test('invalid IDs make no source request and mismatched responses never open controls; current failures stay visible',async t=>{
 const f=await fixture(t,id=>({record:record(id==='first'?'second':id)})),before=f.calls.length;
 await f.ui.openRecord('../foreign');assert.equal(f.calls.length,before);assert.equal(f.dialog.open,false);
 await f.ui.openRecord('first');assert.equal(f.dialog.open,false);assert.ok(f.toasts.length>0);
 const missing=await fixture(t,()=>{throw Object.assign(Error('Original record unavailable'),{status:404});});await missing.ui.openRecord('first');assert.equal(missing.dialog.open,false);assert.match(missing.toasts[0],/unavailable/);
});


test('detached handoff buttons cannot read a source after panel close, page leave or account lock',async t=>{
 for(const change of ['panel','leave','lock'])await t.test(change,async t=>{const f=await fixture(t),button=f.buttons('Open Context controls')[0],before=f.calls.filter(c=>c.action==='get_context_record').length;if(change==='panel'){f.inbox.open=false;f.inbox.dispatch('toggle');}else if(change==='leave')f.ui.setView('notes');else f.ui.lock();await button.onclick();assert.equal(f.calls.filter(c=>c.action==='get_context_record').length,before);assert.equal(f.dialog.open,false);});
});
