import test from 'node:test';
import assert from 'node:assert/strict';
import {mountContext} from '../public/living-context.mjs';
import {timelineFormFilters} from '../public/timeline-filters.mjs';
import {renderTimelineReceipt} from '../public/timeline-receipt.mjs';
import {contextQuery} from '../src/living-context.mjs';
import {contextOperationReceipt} from '../src/capture-retrieval.mjs';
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
const requestId='synthetic-capture-request-001',otherId='synthetic-capture-request-002';
function archive(){const record=(id,version,extra={})=>({id,version,title:'Synthetic '+id,summary:'Source content must not be copied into receipt metadata',category:'preferences',status:'active',importance:'medium',updatedAt:'2026-11-28T12:00:00Z',knowledgeType:'user-statement',reviewStatus:'not-required',source:{type:'conversation',reference:'conversation:corrected',observedAt:'2026-11-28T12:00:00Z'},...extra});return {records:{a:record('a',3,{userLocked:true}),b:record('b',2,{status:'archived'}),c:record('c',2)},revisions:{a:{1:record('a',1,{source:{type:'conversation',reference:'<script>literal source</script>',observedAt:'2026-11-27T12:00:00Z'}}),2:record('a',2)},missing:{1:record('missing',1)}},operations:{[requestId]:{fingerprint:'secret-fingerprint',recordIds:['a','a','b','c','missing'],versions:[1,2,1,0,1]}}};}
function fixture(t,onRead){const old=globalThis.document,root=new Element('section'),body=new Element('body'),calls=[],data=archive();body.append(root);globalThis.document={body,createElement:tag=>new Element(tag),querySelector:()=>root};t.after(()=>globalThis.document=old);const ui=mountContext({timeline:true,api:async(path,options)=>{assert.equal(options,undefined);const u=new URL(path,'https://synthetic.test'),action=u.searchParams.get('action'),args=JSON.parse(u.searchParams.get('args'));calls.push({action,args});if(onRead)return onRead(action,args);if(action==='get_context_record')return {record:data.records[args.recordId]};return contextQuery(data,args,'timeline');},toast(){},navigate(){}});
 const field=name=>walk(root).find(n=>n.attributes['aria-label']===name),click=name=>{const b=walk(body).find(n=>n.tagName==='button'&&n.textContent===name);assert.ok(b,'missing '+name);return b.onclick();};
 return {root,body,ui,calls,data,field,click,panel:()=>root.querySelector('#timeline-operation-receipt'),async show(){ui.setView('timeline');await flush();},apply(id=requestId,reference=''){field('Original operation request ID').value=id;field('Exact source reference').value=reference;root.querySelector('#timeline-source-filters').querySelector('form').onsubmit({preventDefault(){}});}};
}
test('receipt request input is optional, trimmed and constrained to the existing original-key contract',()=>{
 const values={sourceReference:'',observedFrom:'',observedUntil:''};assert.deepEqual(timelineFormFilters({...values,operationRequestId:' '+requestId+' '}),{operationRequestId:requestId});assert.deepEqual(timelineFormFilters(values),{});for(const id of ['short','x'.repeat(81),'bad key with spaces '+requestId])assert.throws(()=>timelineFormFilters({...values,operationRequestId:id}),/original operation request ID/);
});
test('actual receipt projection preserves ordered duplicates and separates committed versions from current states without leaking source content',t=>{
 const f=fixture(t),view=renderTimelineReceipt(contextOperationReceipt(f.data,requestId),requestId,()=>{}),value=view.textContent;
 for(const expected of ['Result 1 · livingContext:a','Result 2 · livingContext:a','Committed version: 1','Committed version: 2','Committed version: 0','Current record: available · version 3','Current user lock: Locked','status archived','Current record: missing','Committed revision metadata: unavailable','<script>literal source</script>','Operation type: Unknown'])assert.ok(value.includes(expected),'missing '+expected);
 assert.ok(!value.includes('secret-fingerprint'));assert.ok(!value.includes('Source content must not'));assert.equal(walk(view).some(n=>n.tagName==='script'),false);
});
test('not-found is not failure and malformed or mismatched evidence is never presented as a valid receipt',t=>{
 const f=fixture(t),receipt=contextOperationReceipt(f.data,requestId),absent=renderTimelineReceipt(contextOperationReceipt(f.data,otherId),otherId,()=>{});assert.match(absent.textContent,/Absence does not prove failure/);assert.equal(walk(absent).filter(n=>n.tagName==='button').length,0);
 for(const bad of [{...receipt,requestId:otherId},{...receipt,status:'complete'},{...receipt,records:[]},{...receipt,records:Array(21).fill(receipt.records[0])},{...receipt,records:[{...receipt.records[0],reference:'https://evil.test'}]},{...receipt,records:[{...receipt.records[0],operationIndex:5}]}])assert.throws(()=>renderTimelineReceipt(bad,requestId,()=>{}),/does not match/);
});
test('drilldown uses only the fixed canonical record identity, ignoring untrusted action payloads',t=>{
 const f=fixture(t),receipt=contextOperationReceipt(f.data,requestId),opened=[];receipt.records[0].readAction={name:'delete_context_record',arguments:{recordId:'a'}};receipt.records[1].readAction={name:'get_context_record',arguments:{recordId:'different'}};const view=renderTimelineReceipt(receipt,requestId,id=>opened.push(id));for(const b of walk(view).filter(n=>n.tagName==='button'))b.onclick();assert.deepEqual(opened,['b','c']);
});
test('actual Timeline combines receipt scope with filters, displays all original outcomes and clears identity on lock',async t=>{
 const f=fixture(t);await f.show();f.apply();await flush();assert.equal(f.calls.at(-1).args.operationRequestId,requestId);assert.equal(f.panel().hidden,false);assert.equal(f.panel().querySelector('article').children.filter(n=>n.tagName==='section').length,5);await f.click('Inspect current record');await flush();assert.deepEqual(f.calls.at(-1),{action:'get_context_record',args:{recordId:'a'}});
 f.apply(requestId,'conversation:missing');await flush();assert.match(f.root.textContent,/No current records match this receipt/);assert.match(f.panel().textContent,/livingContext:missing/);f.click('Clear source filters');await flush();assert.equal(f.calls.at(-1).args.operationRequestId,undefined);assert.equal(f.panel().hidden,true);f.apply();await flush();f.ui.lock();assert.equal(f.field('Original operation request ID').value,'');assert.equal(f.panel().textContent,'');assert.equal(f.panel().hidden,true);
});
test('new receipt query clears old evidence and late previous results cannot replace the current receipt',async t=>{
 const held=deferred(),data=archive(),f=fixture(t,(_action,args)=>args.operationRequestId===requestId?held.promise:contextQuery(data,args,'timeline'));await f.show();f.apply();f.apply(otherId);await flush();assert.match(f.panel().textContent,/No receipt was found/);held.resolve(contextQuery(data,{operationRequestId:requestId},'timeline'));await flush();assert.match(f.panel().textContent,/No receipt was found/);assert.ok(!f.panel().textContent.includes('livingContext:a'));
});
test('failed or mismatched lookup never reuses prior receipt evidence; other feeds hide it',async t=>{
 const data=archive();let mode='normal';const f=fixture(t,(_action,args)=>{if(mode==='fail')return Promise.reject(Error('Synthetic receipt unavailable'));return contextQuery(data,mode==='mismatch'?{operationRequestId:requestId}:args,'timeline');});await f.show();f.apply();await flush();mode='fail';f.click('Refresh');await flush();assert.equal(f.panel().hidden,true);assert.equal(f.panel().textContent,'');assert.match(f.root.textContent,/Synthetic receipt unavailable/);mode='mismatch';f.apply(otherId);await flush();assert.equal(f.panel().hidden,true);assert.match(f.root.textContent,/does not match this request/);mode='normal';f.apply(otherId);await flush();const view=f.field('Context view');view.value='changed';view.onchange();await flush();assert.equal(f.panel().hidden,true);
});
test('locking during a receipt lookup clears evidence and the new account cannot receive its late metadata',async t=>{
 const old=archive(),held=deferred();let newAccount=false;const f=fixture(t,(_action,args)=>newAccount?contextQuery({records:{},operations:{}},args,'timeline'):args.operationRequestId?held.promise:contextQuery(old,args,'timeline'));await f.show();f.apply();f.ui.lock();newAccount=true;f.ui.setView('timeline');held.resolve(contextQuery(old,{operationRequestId:requestId},'timeline'));await flush();assert.equal(f.field('Original operation request ID').value,'');assert.equal(f.panel().hidden,true);assert.equal(f.panel().textContent,'');f.apply();await flush();assert.match(f.panel().textContent,/No receipt was found/);assert.ok(!f.panel().textContent.includes('livingContext:a'));
});
