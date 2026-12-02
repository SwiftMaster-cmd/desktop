import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const code=await readFile(new URL('../public/ct-kit.mjs',import.meta.url),'utf8');
const start=code.indexOf('sfx: (() => {')+'sfx: '.length,end=code.indexOf('\n    /** screen effects',start);
const audioCode=code.slice(start,end).trim().replace(/,$/,'');
function fixture({deferResume=false,audioSession=true}={}){
  const events=new Map(),timers=new Map(),contexts=[],session=[],parent={};let next=0;
  const listener=(type,fn)=>{const list=events.get(type)??[];list.push(fn);events.set(type,list);};
  const param=()=>({value:0,setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){},setTargetAtTime(){}});
  const node=()=>({connect(){return this;},start(){this.started=true;},stop(){this.stops=(this.stops??0)+1;},frequency:param(),Q:param(),gain:param()});
  class Context {
    constructor(){this.state='suspended';this.currentTime=0;this.sampleRate=100;this.nodes=[];this.destination={};contexts.push(this);}
    resume(){this.resumes=(this.resumes??0)+1;if(deferResume)return new Promise(resolve=>{this.completeResume=()=>{this.state='running';resolve();};});this.state='running';return Promise.resolve();}
    suspend(){this.suspends=(this.suspends??0)+1;this.state='suspended';return Promise.resolve();}
    createBuffer(channels,length){return {getChannelData:()=>new Float32Array(Math.ceil(length))};}
    createBufferSource(){const n=node();this.nodes.push(n);return n;}
    createOscillator(){const n=node();this.nodes.push(n);return n;}
    createGain(){return node();}createBiquadFilter(){return node();}createConvolver(){return node();}
    createDynamicsCompressor(){return {connect(){return this;},threshold:param(),ratio:param(),attack:param(),release:param()};}
  }
  const document={hidden:false,addEventListener:listener},navigator={};
  if(audioSession)navigator.audioSession={set type(value){session.push(value);}};
  const sfx=vm.runInNewContext(audioCode,{window:{AudioContext:Context},navigator,document,parent,addEventListener:listener,setTimeout:(fn,delay)=>{const id=++next;timers.set(id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id),Audio:()=>assert.fail('No silent audio element may be created')});
  return {sfx,contexts,session,timers,document,parent,emit:(type,ev={})=>{for(const fn of events.get(type)??[])fn(ev);},flush:()=>new Promise(r=>setImmediate(r))};
}
test('opening a view, ordinary taps and unlock do not acquire playback or create silent audio',()=>{
  const f=fixture();for(const type of ['pointerdown','pointerup','touchend','click','keydown'])f.emit(type);
  f.sfx.unlock();f.sfx('not-a-sound');assert.equal(f.contexts.length,0);assert.deepEqual(f.session,[]);
});
test('requested sound mixes with music and suspends once its audible tail ends',async()=>{
  const f=fixture();f.sfx('coin');await f.flush();assert.equal(f.contexts.length,1);assert.deepEqual(f.session,['ambient']);assert.ok(f.contexts[0].nodes.every(n=>n.started));
  const timer=[...f.timers.values()][0];assert.ok(timer.delay>=1900,'do not suspend before the coin and reverb finish');timer.fn();await f.flush();
  assert.equal(f.contexts[0].state,'suspended');assert.equal(f.sfx.ready,false);
  f.sfx('tap');await f.flush();assert.equal(f.contexts.length,1);assert.equal(f.contexts[0].resumes,2);assert.equal(f.sfx.ready,true);
});
test('muted or zero-volume effects never start audio and muting an active effect releases it',async()=>{
  const f=fixture();f.sfx.muted=true;f.sfx('tap');f.sfx.muted=false;f.sfx.setVolume(0);f.sfx('tap');assert.equal(f.contexts.length,0);
  f.sfx.setVolume(.5);f.sfx('win');await f.flush();f.sfx.muted=true;await f.flush();assert.equal(f.contexts[0].state,'suspended');assert.equal(f.timers.size,0);
});
test('hidden frames and pages release audio, reject stale resume and do not restart when merely shown',async()=>{
  const f=fixture({deferResume:true});f.sfx('tap');const ac=f.contexts[0];f.emit('message',{source:f.parent,data:{ctVisible:false}});ac.completeResume();await f.flush();
  assert.equal(ac.nodes.length,0);assert.equal(ac.state,'suspended');assert.equal(f.sfx.ready,false);f.emit('message',{source:f.parent,data:{ctVisible:true}});assert.equal(ac.resumes,1);
  const g=fixture({audioSession:false});g.sfx('tap');await g.flush();g.document.hidden=true;g.emit('visibilitychange');assert.equal(g.contexts[0].state,'suspended');g.sfx('coin');assert.equal(g.contexts[0].resumes,1);
});

test('unmuting before an old resume completes cannot leave a silent context running',async()=>{
  const f=fixture({deferResume:true});f.sfx('coin');const ac=f.contexts[0];f.sfx.muted=true;f.sfx.muted=false;ac.completeResume();await f.flush();
  assert.equal(ac.nodes.length,0);assert.equal(ac.state,'suspended');assert.equal(f.sfx.ready,false);
});

test('an old cancelled resume cannot cancel a newer deliberately requested sound',async()=>{
  const f=fixture({deferResume:true});f.sfx('coin');const ac=f.contexts[0],oldResume=ac.completeResume;
  f.sfx.muted=true;f.sfx.muted=false;f.sfx('tap');const newResume=ac.completeResume;
  oldResume();await f.flush();newResume();await f.flush();assert.ok(ac.nodes.length>0);assert.equal(ac.state,'running');assert.equal(f.sfx.ready,true);
});

test('every built-in effect has a bounded audible tail and navigation releases all active sources',async()=>{
  const f=fixture();for(const name of f.sfx.names){f.sfx(name);await f.flush();}
  assert.equal(f.timers.size,1);assert.ok([...f.timers.values()][0].delay<5000);const ac=f.contexts[0];assert.ok(ac.nodes.length>20);
  f.emit('pagehide');await f.flush();assert.equal(ac.state,'suspended');assert.ok(ac.nodes.every(n=>n.stops>=2));assert.equal(f.timers.size,0);
});

test('a browser-discarded audio context is recreated only for the next requested effect',async()=>{
  const f=fixture();f.sfx('tap');await f.flush();f.contexts[0].state='closed';f.emit('click');assert.equal(f.contexts.length,1);
  f.sfx('coin');await f.flush();assert.equal(f.contexts.length,2);assert.equal(f.contexts[1].state,'running');assert.equal(f.sfx.ready,true);
});
