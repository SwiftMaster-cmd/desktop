import test from 'node:test';
import assert from 'node:assert/strict';
import {mountCognitiveOperations} from '../public/cognitive-operations.mjs';
import {emptyHeartbeat} from '../src/intelligence-heartbeat.mjs';
import {readCognitive, mutateCognitive} from '../src/cognitive-operations.mjs';

class Element {
  constructor(tag) { this.tagName=tag; this.children=[]; this.attributes={}; this.className=''; this.value=''; this.disabled=false; this.ownText=''; }
  append(...rows) { this.children.push(...rows); }
  replaceChildren(...rows) { this.ownText=''; this.children=[...rows]; }
  setAttribute(key,value) { this.attributes[key]=String(value); }
  set textContent(value) { this.ownText=String(value??''); this.children=[]; }
  get textContent() { return this.ownText+this.children.map(row=>row.textContent).join(' '); }
  querySelector(selector) { return walk(this).find(row=>selector.startsWith('.')&&row.className.split(' ').includes(selector.slice(1))); }
}
const walk=root=>[root,...root.children.flatMap(walk)];
const button=(root,label)=>walk(root).find(row=>row.tagName==='button'&&(row.textContent===label||row.attributes['aria-label']===label));
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const labels={recall:'Recall saved knowledge',metadata:'Save metadata'};

function fixture(t) {
  const previousDocument=globalThis.document,root=new Element('section');
  globalThis.document={querySelector:()=>root,createElement:tag=>new Element(tag)};
  const accounts={A:emptyHeartbeat(),B:emptyHeartbeat()},requests=[],running=[],toasts=[];
  const tools=[{name:'run_cognitive_recall'},{name:'run_intelligence_heartbeat'}];
  let account='A';
  const result=owner=>({status:'complete',receiptId:'synthetic-recall-'+owner,notice:'Synthetic '+owner+' retrieval.',unavailableSources:[],records:[{
    reference:'foundations:synthetic-'+owner,title:'Synthetic '+owner+' result',summary:'Private '+owner+' result',version:1,
    updatedAt:'2026-12-03T00:00:00Z',freshness:{reviewDue:false},relevance:{matchedTerms:['synthetic'],expandedConcepts:[]}
  }]});
  const ui=mountCognitiveOperations({api:async(path,options)=>{
    if(options?.body){
      let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});
      const row={owner:account,action:options.body.action,args:structuredClone(options.body.args),resolve,reject,settled:false};
      requests.push(row);
      await promise;
      return row.action==='update_cognitive_operation'?mutateCognitive(accounts[row.owner],row.action,row.args,{actor:'user'}):result(row.owner);
    }
    const url=new URL(path,'https://synthetic.test');
    return readCognitive(accounts[account],url.searchParams.get('action'),JSON.parse(url.searchParams.get('args')),tools);
  },toast:message=>toasts.push(message),navigate(){}});
  function settle(index,failure=false) {
    const row=requests[index];assert.ok(row,'expected pending mutation');
    if(row.settled)return;row.settled=true;
    failure?row.reject(Error('Private '+row.owner+' failure')):row.resolve();
  }
  t.after(async()=>{
    for(let i=0;i<requests.length;i++)settle(i);
    await Promise.allSettled(running);
    globalThis.document=previousDocument;
  });
  return {root,ui,requests,toasts,settle,running,
    async open(kind) {
      if(!root.children.length||root.hidden){ui.setView('cognitive');await flush();}
      button(root,'Inspect '+(kind==='recall'?'Recall':'Verify')).onclick();await flush();
    },
    submit(kind,query='Synthetic topic') {
      const form=walk(root).find(row=>row.tagName==='form'&&button(row,labels[kind]));
      assert.ok(form,'expected mutation form');
      const input=walk(form).find(row=>row.tagName==='input');if(input)input.value=query;
      const promise=form.onsubmit({preventDefault(){}});running.push(promise);
      return {form,input,run:button(form,labels[kind]),promise};
    },
    async switchAccount() { ui.lock();account='B';ui.setView('cognitive');await flush(); }
  };
}

test('stale Recall and metadata cleanup cannot unlock a newer session mutation or navigate away from it',async t=>{
  for(const oldKind of ['recall','metadata'])for(const currentKind of ['recall','metadata'])for(const failure of [false,true]){
    await t.test(oldKind+' → '+currentKind+' old '+(failure?'error':'success'),async t=>{
      const f=fixture(t);await f.open(oldKind);const old=f.submit(oldKind,'A synthetic topic');
      assert.equal(f.requests.length,1);
      await f.switchAccount();await f.open(currentKind);const current=f.submit(currentKind,'B synthetic topic');
      assert.equal(f.requests.length,2);assert.equal(current.run.disabled,true);
      f.settle(0,failure);await old.promise;await flush();
      assert.ok(!f.root.textContent.includes('Private A'));
      assert.equal(f.toasts.length,0);
      const duplicate=current.form.onsubmit({preventDefault(){}});f.running.push(duplicate);
      assert.equal(f.requests.length,2,'an old finalizer must not allow a duplicate current mutation');
      await duplicate;
      button(f.root,'All operations').onclick();await flush();
      assert.ok(walk(f.root).includes(current.form),'pending current form and draft must remain mounted');
      if(current.input)assert.equal(current.input.value,'B synthetic topic');
      f.settle(1);await current.promise;await flush();
      if(currentKind==='recall')assert.match(f.root.textContent,/Private B result/);
      else assert.equal(f.toasts.length,1);
      button(f.root,'All operations').onclick();await flush();
      assert.equal(walk(f.root).find(row=>row.tagName==='h1').textContent,'Cognitive Operations');
    });
  }
});

test('the current session failure unlocks its own form and retries with the same submission identity',async t=>{
  for(const kind of ['recall','metadata'])await t.test(kind,async t=>{
    const f=fixture(t);await f.open(kind);const old=f.submit(kind,'A topic');
    await f.switchAccount();await f.open(kind);const current=f.submit(kind,'B topic');
    f.settle(0);await old.promise;
    f.settle(1,true);await current.promise;await flush();
    assert.match(f.root.textContent,/Private B failure/);
    assert.ok(!f.root.textContent.includes('Private A'));
    assert.equal(current.run.disabled,false);if(current.input)assert.equal(current.input.disabled,false);
    const retry=f.submit(kind,'B topic');
    assert.equal(f.requests.length,3);
    assert.deepEqual(f.requests[2].args,f.requests[1].args);
    f.settle(2);await retry.promise;await flush();
    if(kind==='recall')assert.match(f.root.textContent,/Private B result/);
    else assert.equal(f.toasts.length,1);
    button(f.root,'All operations').onclick();await flush();
    assert.equal(walk(f.root).find(row=>row.tagName==='h1').textContent,'Cognitive Operations');
  });
});
