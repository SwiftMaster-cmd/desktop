import test from 'node:test';
import assert from 'node:assert/strict';
import {mountContext} from '../public/living-context.mjs';
import {handleContext} from '../worker/living-context.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.attributes={};this.events={};this.value='';this.text='';this.open=false;this.hidden=false;this.disabled=false;}
 append(...nodes){for(const n of nodes){if(n.parentElement)n.parentElement.children=n.parentElement.children.filter(c=>c!==n);n.parentElement=this;this.children.push(n);}}
 after(node){if(this.parentElement){const p=this.parentElement;node.parentElement=p;p.children.splice(p.children.indexOf(this)+1,0,node);}}
 prepend(node){this.insertBefore(node,this.children[0]);}insertBefore(node,before){if(node.parentElement)node.parentElement.children=node.parentElement.children.filter(c=>c!==node);node.parentElement=this;const i=this.children.indexOf(before);this.children.splice(i<0?this.children.length:i,0,node);}
 replaceChildren(...nodes){for(const n of this.children)n.parentElement=null;this.children=[];this.text='';this.append(...nodes);}setAttribute(k,v){this.attributes[k]=String(v);}addEventListener(k,fn){(this.events[k]??=[]).push(fn);}dispatch(k){for(const fn of this.events[k]??[])fn({preventDefault(){}});}close(){const was=this.open;this.open=false;if(was)this.dispatch('close');}showModal(){this.open=true;}focus(){}
 set textContent(v){this.replaceChildren();this.text=String(v??'');}get textContent(){return this.text+this.children.map(n=>n.textContent).join(' ');}querySelector(s){return walk(this).find(n=>s.startsWith('#')?n.id===s.slice(1):n.tagName===s);}
}
const walk=n=>[n,...n.children.flatMap(walk)],flush=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};};
const record=(id,links=[])=>({id,title:'Source '+id,summary:'Original source summary',category:'preferences',importance:'medium',status:'active',reviewStatus:'needs-review',knowledgeType:'inference',confidence:'low',userLocked:true,version:2,updatedAt:'2026-12-04T00:00:00Z',relatedRecords:links,tags:[],source:{type:'user-entry'}});
function archive(n=23){const records={target:record('target')};for(let i=0;i<n;i++){const id='source'+String(i).padStart(2,'0');records[id]=record(id,[{module:'livingContext',recordId:'target',relationship:i===0?'<script>Literal saved label</script>':'Explicit saved link'}]);}if(n){records.source00.title='<script>Literal source title</script>';records.source00.status='archived';}if(n>1){records.source01.reviewStatus='disputed';records.source01.version=null;}return {records};}

async function mounted(t){
 const f=await heartbeatFixture(),oldFetch=globalThis.fetch,oldDocument=globalThis.document;
 globalThis.fetch=f.fetch;const body=new Element('body'),root=new Element('section');body.append(root);
 globalThis.document={body,addEventListener(){},createElement:tag=>new Element(tag),querySelector:selector=>{assert.equal(selector,'#timeline-screen');return root;}};
 t.after(()=>{globalThis.fetch=oldFetch;globalThis.document=oldDocument;});
 const data=f.db.get('user-context/'+f.uid).value;data.records=archive(12).records;
 const before=JSON.stringify([...f.db]),jwt='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s',calls=[];let hold;
 const ui=mountContext({timeline:true,api:async(path,options)=>{assert.equal(options,undefined);const url=new URL(path,'https://site.test'),args=JSON.parse(url.searchParams.get('args')??'{}'),action=url.searchParams.get('action');calls.push({action,args});const response=await handleContext(new Request(url,{headers:{Authorization:'Bearer '+jwt,'oai-authenticated-user-id':'synthetic-caller'}}),f.env);assert.equal(response.status,200);const result=await response.json();if(hold&&action==='get_context_record'&&args.recordId==='source00'&&!args.includeBacklinks)return hold.promise.then(()=>result);return result;},toast:message=>assert.fail(message),navigate:()=>assert.fail('No cross-module navigation')});
 const waitFor=async fn=>{for(let i=0;i<30;i++){const result=fn();if(result)return result;await flush();}assert.fail('Mounted view did not settle');};
 ui.setView('timeline');const card=await waitFor(()=>walk(root).find(n=>n.className==='context-card'&&n.textContent.includes('Source target')));await card.onclick();const dialog=walk(body).find(n=>n.attributes['aria-label']==='Context record'),panel=walk(dialog).find(n=>n.className==='context-backlinks'),button=(text,within=panel)=>walk(within).find(n=>n.tagName==='button'&&n.textContent===text);
 return {f,ui,root,body,dialog,panel,button,calls,before,holdSource(){hold=deferred();return hold;},assertReadOnly(){assert.equal(JSON.stringify([...f.db]),before);assert.equal(f.providerCalls,0);assert.ok(f.calls.filter(c=>c.path.startsWith('user-')).every(c=>c.method==='GET'));}};
}
test('Timeline list-card entry loads original identity, explicitly pages backlinks and opens canonical source through real readers',async t=>{
 const f=await mounted(t);assert.equal(f.calls[0].action,'get_life_timeline');assert.deepEqual(f.calls.filter(c=>c.action==='get_context_record').map(c=>c.args),[{recordId:'target'}]);assert.equal(f.panel.open,false);
 f.panel.open=true;await f.button('Read incoming links').onclick();assert.match(f.panel.textContent,/10 of 12/);await f.button('More incoming links').onclick();assert.match(f.panel.textContent,/12 of 12/);await f.button('Inspect referring record').onclick();assert.match(f.dialog.textContent,/<script>Literal source title<\/script>/);assert.equal(f.panel.open,false);assert.equal(f.calls.at(-1).action,'get_context_record');assert.deepEqual(f.calls.at(-1).args,{recordId:'source00'});const next=walk(f.dialog).find(n=>n.className==='context-backlinks');assert.equal(next.open,false);f.assertReadOnly();
});
test('Timeline source point read finishing after route leave cannot reopen a private inspector',async t=>{
 const f=await mounted(t);f.panel.open=true;await f.button('Read incoming links').onclick();const held=f.holdSource(),pending=f.button('Inspect referring record').onclick();f.ui.setView('context');held.resolve();await pending;assert.ok(!f.dialog.textContent.includes('<script>Literal source title</script>'));assert.equal(f.panel.open,false);f.assertReadOnly();
});
