import test from 'node:test';
import assert from 'node:assert/strict';
import {mountPresenceChat} from '../public/presence/chat.mjs';
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.value='';this.text='';this.disabled=false;this.hidden=false;}
 append(...rows){this.children.push(...rows);}replaceChildren(...rows){this.children=[...rows];this.text='';}setAttribute(){}
 set textContent(value){this.text=String(value??'');this.children=[];}get textContent(){return this.text+this.children.map(row=>row.textContent).join(' ');}
}
const walk=root=>[root,...root.children.flatMap(walk)],find=(root,tag,text)=>walk(root).find(row=>row.tagName===tag&&(text===undefined||row.textContent===text)),flush=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t){
 const previous=globalThis.document,body=new Element('section'),composer=new Element('form'),requests=[];
 globalThis.document={createElement:tag=>new Element(tag)};
 let active=false,page=0,refreshes=0,lasts=0;
 const ui=mountPresenceChat({api:async(path,args)=>new Promise((resolve,reject)=>requests.push({path,args:structuredClone(args),resolve,reject})),body,composer,pager:{refresh(){refreshes++;},last(){lasts++;page=99;}},isActive:()=>active,onOpen(){active=true;page=0;}});
 t.after(async()=>{for(const r of requests)r.resolve({reply:'Cleanup'});await flush();globalThis.document=previous;});
 return {ui,body,composer,requests,get page(){return page;},get refreshes(){return refreshes;},get lasts(){return lasts;},send(text){find(composer,'textarea').value=text;composer.onsubmit({preventDefault(){}});},readOther(){active=false;ui.hide();page=2;const reader=new Element('saved-note');reader.textContent='A reader on page three';body.replaceChildren(reader);return reader;}};
}
test('late chat success or error cannot move or refresh another open reader',async t=>{
 for(const failure of [false,true])await t.test(failure?'error':'success',async t=>{
  const f=setup(t);f.ui.open();f.send('A synthetic message');const reader=f.readOther(),lasts=f.lasts,refreshes=f.refreshes;
  failure?f.requests[0].reject(Error('Synthetic uncertain delivery')):f.requests[0].resolve({reply:'Saved for your return.'});await flush();
  assert.equal(f.page,2,'the reader must retain its selected page');assert.equal(f.lasts,lasts);assert.equal(f.refreshes,refreshes);assert.equal(f.body.children[0],reader);assert.equal(f.composer.hidden,true);
  f.ui.open();assert.equal(find(f.composer,'textarea').disabled,failure);
  if(failure){assert.match(f.body.textContent,/Synthetic uncertain delivery/);find(f.body,'button','Check / retry reply').onclick();assert.deepEqual(f.requests[1].args,f.requests[0].args);f.requests[1].resolve({reply:'Recovered on return.'});await flush();assert.match(f.body.textContent,/Recovered on return/);assert.equal(walk(f.body).filter(row=>row.tagName==='p'&&row.textContent==='A synthetic message').length,1);}
  else assert.match(f.body.textContent,/Saved for your return/);
 });
});
test('active chat keeps its existing latest-page behavior for both completion outcomes',async t=>{
 for(const failure of [false,true])await t.test(String(failure),async t=>{const f=setup(t);f.ui.open();f.send('Hello');const before=f.lasts;failure?f.requests[0].reject(Error('Try the same request')):f.requests[0].resolve({reply:'An active reply.'});await flush();assert.equal(f.lasts,before+1);assert.equal(f.page,99);assert.equal(find(f.composer,'textarea').disabled,failure);});
});
test('an old account completion cannot move the reader or unlock the newer pending conversation',async t=>{
 const f=setup(t);f.ui.open();f.send('Old account');f.ui.reset();f.ui.open();f.send('New account');const before=f.lasts;f.requests[0].resolve({reply:'Old private reply'});await flush();assert.equal(f.lasts,before);assert.equal(find(f.composer,'textarea').disabled,true);assert.ok(!f.body.textContent.includes('Old private reply'));f.requests[1].resolve({reply:'Current reply'});await flush();assert.match(f.body.textContent,/Current reply/);assert.equal(find(f.composer,'textarea').disabled,false);
});
