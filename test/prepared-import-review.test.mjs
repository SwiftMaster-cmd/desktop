import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectPreparedImport,mountPreparedImport} from '../public/prepared-import.mjs';
import {callContext} from '../worker/living-context.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {integrationSnapshot} from '../src/integration.mjs';
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.value='';this.text='';this.hidden=false;this.disabled=false;this.open=false;}
 append(...nodes){for(const n of nodes){if(n.parentElement)n.parentElement.children=n.parentElement.children.filter(c=>c!==n);n.parentElement=this;this.children.push(n);}}
 after(node){const parent=this.parentElement;if(parent){node.parentElement=parent;parent.children.splice(parent.children.indexOf(this)+1,0,node);}}
 replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];this.text='';this.append(...nodes);}
 setAttribute(k,v){this.attributes[k]=String(v);}addEventListener(){}close(){this.open=false;}showModal(){this.open=true;}
 set textContent(v){this.replaceChildren();this.text=String(v??'');}get textContent(){return this.text+this.children.map(n=>n.textContent).join(' ');}
 querySelector(s){return walk(this).find(n=>s.startsWith('#')?n.id===s.slice(1):s.startsWith('.')?n.className===s.slice(1):n.tagName===s);}
}
const walk=n=>[n,...n.children.flatMap(walk)],flush=()=>new Promise(r=>setImmediate(r)),deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};};
const record=(extra={})=>({category:'preferences',title:' A synthetic preference ',summary:'An explicitly supplied statement.',knowledgeType:'inference',source:{type:'conversation',reference:'synthetic:conversation',excerpt:'<script>literal source text</script>'},...extra}),draft=rows=>JSON.stringify(rows??[record()]),ack=rows=>({records:rows.map((_,i)=>({id:'synthetic_'+i,version:1}))});
function setup(t,submit=async args=>ack(args.records)){const old=globalThis.document;globalThis.document={createElement:tag=>new Element(tag)};t.after(()=>globalThis.document=old);const calls=[];let imported=0;const ui=mountPreparedImport({submit:args=>{calls.push(structuredClone(args));return submit(args);},onImported:()=>imported++}),root=ui.element,input=walk(root).find(n=>n.tagName==='textarea'),upload=walk(root).find(n=>n.type==='file'),button=name=>walk(root).find(n=>n.tagName==='button'&&n.textContent===name);return {ui,root,input,upload,calls,button,get imported(){return imported;},edit(value=draft()){input.value=value;input.oninput();},preview(){button('Preview records').onclick();},save(){return button('Import records').onclick();}};}
test('local inspection validates bounded original rows with shared normalization without inventing defaults',()=>{
 const raw=[record()],before=structuredClone(raw),view=inspectPreparedImport(JSON.stringify({records:raw}));assert.deepEqual(view.rows,before);assert.deepEqual(raw,before);assert.equal(view.normalized[0].title,'A synthetic preference');assert.equal(view.normalized[0].reviewStatus,undefined);
 for(const bad of ['bad','[]','null',JSON.stringify(Array(21).fill(record())),draft([record({source:{type:'unsupported'}})]),draft([record({unsupported:true})]),draft([record({category:undefined})]),draft([record({details:'界'.repeat(35000)})])])assert.throws(()=>inspectPreparedImport(bad));
 assert.throws(()=>inspectPreparedImport(draft([record({details:'界'.repeat(35000)})])),/UTF-8/);
});
test('preview makes no writes and renders inference, source and all supplied fields as literal text',t=>{
 const f=setup(t);f.edit();assert.equal(f.button('Import records').disabled,true);f.preview();assert.equal(f.calls.length,0);assert.equal(f.button('Import records').disabled,false);for(const value of ['inference','synthetic:conversation','<script>literal source text</script>','Server decides on import','No records have been written'])assert.ok(f.root.textContent.includes(value));assert.equal(walk(f.root).some(n=>n.tagName==='script'),false);
});
test('only the exact reviewed draft can import; editing requires review again and successful result exposes its original request ID',async t=>{
 const f=setup(t);f.edit();await f.save();assert.equal(f.calls.length,0);f.preview();f.input.value=draft([record({title:'Changed draft'})]);await f.save();assert.equal(f.calls.length,0);f.input.oninput();assert.equal(f.button('Import records').disabled,true);f.preview();await f.save();assert.equal(f.calls.length,1);assert.equal(f.calls[0].records[0].title,'Changed draft');assert.match(f.root.textContent,new RegExp(f.calls[0].requestId));assert.equal(f.input.value,'');assert.equal(f.imported,1);
});
test('duplicate submissions are guarded and uncertain unchanged retries retain exact payload/key',async t=>{
 const held=deferred();let count=0;const f=setup(t,args=>++count===1?held.promise:{alreadyApplied:true,recordIds:['synthetic_0'],versions:[1]});f.edit();f.preview();const first=f.save();await f.save();assert.equal(f.calls.length,1);assert.equal(f.input.disabled,true);held.reject(Error('Synthetic uncertain delivery'));await first;assert.match(f.root.textContent,/may already have applied/);assert.equal(f.button('Import records').disabled,false);await f.save();assert.deepEqual(f.calls[1],f.calls[0]);assert.match(f.root.textContent,/existing receipt/);assert.equal(f.imported,1);
});
test('unreadable success is not confirmed; a newly edited and reviewed payload receives a new key',async t=>{
 const f=setup(t,async()=>({records:{length:1}}));f.edit();f.preview();await f.save();assert.equal(f.imported,0);assert.match(f.root.textContent,/unreadable/);f.edit(draft([record({title:'An explicitly different import'})]));f.preview();await f.save();assert.notEqual(f.calls[0].requestId,f.calls[1].requestId);
});
test('older file reads cannot replace a newer selection or account, and a pending file invalidates review',async t=>{
 const a=deferred(),b=deferred(),f=setup(t);f.edit();f.preview();f.upload.files=[{size:10,text:()=>a.promise}];const first=f.upload.onchange();assert.equal(f.button('Import records').disabled,true);assert.equal(f.button('Preview records').disabled,true);f.upload.files=[{size:10,text:()=>b.promise}];const second=f.upload.onchange();a.resolve('Old private draft');await first;b.resolve(draft([record({title:'New file'})]));await second;assert.match(f.input.value,/New file/);assert.equal(f.button('Import records').disabled,true);const c=deferred();f.upload.files=[{size:10,text:()=>c.promise}];const third=f.upload.onchange();f.ui.lock();c.resolve('Prior account file');await third;assert.equal(f.input.value,'');assert.ok(!f.root.textContent.includes('Prior account file'));
});
test('old-account import success/error cannot clear or unlock the newer pending draft',async t=>{
 for(const fail of [false,true])await t.test(String(fail),async t=>{const old=deferred(),current=deferred();let calls=0;const f=setup(t,()=>++calls===1?old.promise:current.promise);f.edit();f.preview();const first=f.save();f.ui.lock();f.edit(draft([record({title:'New owner draft'})]));f.preview();const second=f.save();fail?old.reject(Error('Prior owner private failure')):old.resolve(ack([record()]));await first;assert.match(f.input.value,/New owner draft/);assert.equal(f.input.disabled,true);assert.ok(!f.root.textContent.includes('Prior owner private'));assert.equal(f.imported,0);current.resolve(ack([record()]));await second;assert.equal(f.imported,1);assert.equal(f.input.value,'');});
});
test('a previous account file error cannot leak into or unlock the current pending import',async t=>{
 const file=deferred(),save=deferred(),f=setup(t,()=>save.promise);f.upload.files=[{size:5,text:()=>file.promise}];const reading=f.upload.onchange();f.ui.lock();f.edit();f.preview();const importing=f.save();file.reject(Error('Private previous file error'));await reading;assert.equal(f.input.disabled,true);assert.ok(!f.root.textContent.includes('Private previous file'));save.resolve(ack([record()]));await importing;assert.equal(f.imported,1);
});
test('actual original import handler writes once after explicit review; lost delivery recovers same receipt without duplicates',async t=>{
 const transport=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=transport.fetch;t.after(()=>globalThis.fetch=old);let attempts=0;const before=Object.keys(transport.db.get('user-context/'+transport.uid).value.records).length,f=setup(t,async args=>{const result=await callContext('import_context_records',args,transport.token,transport.env,{actor:'user'});if(++attempts===1)throw Error('Synthetic response lost after commit');return result;});f.edit();f.preview();assert.equal(Object.keys(transport.db.get('user-context/'+transport.uid).value.records).length,before);await f.save();assert.equal(Object.keys(transport.db.get('user-context/'+transport.uid).value.records).length,before+1);await f.save();assert.equal(Object.keys(transport.db.get('user-context/'+transport.uid).value.records).length,before+1);assert.equal(f.calls[0].requestId,f.calls[1].requestId);assert.equal(transport.providerCalls,0);assert.equal(f.imported,1);
});
test('capability metadata distinguishes local supplied-field review from unavailable server capture preview',()=>{const value=integrationSnapshot([]).captureRetrieval;assert.equal(value.previewAvailable,false);assert.equal(value.preparedImportReview.available,true);assert.match(value.preparedImportReview.scope,/no network access, server dry-run/);});
