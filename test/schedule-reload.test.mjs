import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { scheduleReload } from '../scripts/schedule-reload.mjs';
test('updated hosts own refresh scheduling without extra restart helpers',async()=>{
  const result=await scheduleReload({fetchImpl:async()=>({ok:true,json:async()=>({automaticRefresh:true})}),probe:()=>assert.fail('No service control needed'),spawnProcess:()=>assert.fail('No duplicate helper')});assert.equal(result.state,'host-watching');
});

test('manual host mode never falls through to a legacy automatic restart',async()=>{
 const result=await scheduleReload({fetchImpl:async()=>({ok:true,json:async()=>({automaticRefresh:false,mode:'manual'})}),probe:()=>assert.fail('Do not change manual update preference'),spawnProcess:()=>assert.fail('No restart helper for a manual host')});assert.equal(result.state,'manual-update-ready');
});
test('denied or inactive service control leaves the completed update pending without claiming activation',async()=>{
  for(const probe of [async()=>{throw Error('Denied');},async()=>({stdout:'inactive\n'})]){
    const result=await scheduleReload({fetchImpl:async()=>{throw Error('No loopback');},probe,spawnProcess:()=>assert.fail('No unauthorized service attempt')});assert.equal(result.state,'pending-host');
  }
});
test('older reachable active hosts automatically schedule the existing idle-safe helper',async()=>{
  let args,options,unref=false;const result=await scheduleReload({root:'/repo',base:'http://localhost:3000',fetchImpl:async()=>({ok:false,status:404}),probe:async()=>({stdout:'active\n'}),spawnProcess:(binary,a,o)=>{args=a;options=o;const p=new EventEmitter();p.unref=()=>{unref=true;};queueMicrotask(()=>p.emit('spawn'));return p;}});
  assert.equal(result.state,'scheduled-when-idle');assert.deepEqual(args,['/repo/scripts/safe-reload.mjs']);assert.equal(options.detached,true);assert.equal(unref,true);assert.equal(options.env.DESKTOP_URL,'http://localhost:3000');
});
