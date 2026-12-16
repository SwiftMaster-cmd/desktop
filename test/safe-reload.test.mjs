import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantActivity, waitForIdle } from '../scripts/safe-reload.mjs';
const reply=body=>({ok:true,status:200,json:async()=>body});
const fixture=overrides=>async url=>{const path=new URL(url).pathname;if(overrides?.[path])return overrides[path]();return reply(path.endsWith('/tasks')?{tasks:[]}:path.endsWith('/state')?{runtime:{activeRunIds:[]}}:path==='/local/status'?{terminals:[]}:path==='/local/rooms/active'?{runs:[]}:{sessions:[]});};
test('reload waits for legacy conversations, Together and orchestration rather than only tracked tasks',async()=>{
  for(const [path,body] of [['/local/claude/sessions',{sessions:[{running:true}]}],['/local/antigravity/sessions',{sessions:[{running:true}]}],['/local/codexchat/sessions',{sessions:[{running:true}]}],['/local/together/sessions',{sessions:[{running:true}]}],['/local/status',{terminals:[{id:'live-shell'}]}],['/local/rooms/active',{runs:[{}]}],['/local/orchestration/state',{runtime:{activeRunIds:['run']}}]]){
    const state=await assistantActivity('http://localhost:3000',{fetchImpl:fixture({[path]:()=>reply(body)})});assert.equal(state.known,true);assert.equal(state.busy,1);
  }
});
test('failed, denied, malformed and unreachable observations never authorize a restart',async()=>{
  for(const fail of [()=>({ok:false,status:403}),()=>reply({}),()=>{throw Error('Offline');}]){const state=await assistantActivity('http://localhost:3000',{fetchImpl:fixture({'/local/claude/sessions':fail})});assert.equal(state.known,false);}
  assert.equal((await assistantActivity('http://localhost:3000',{fetchImpl:async()=>({status:404,ok:false})})).known,false);
});
test('verified idle services permit readiness and an unsupported old orchestration route is harmless',async()=>{
  const state=await assistantActivity('http://localhost:3000',{fetchImpl:fixture({'/local/orchestration/state':()=>({status:404,ok:false})})});assert.equal(state.known,true);assert.equal(state.busy,0);
});

test('an open Desktop terminal explains the activation blocker and never becomes idle on timeout', async () => {
  let clock = 0;
  const messages = [];
  const ready = await waitForIdle({
    activity: () => assistantActivity('http://localhost:3000', { fetchImpl: fixture({ '/local/status': () => reply({ terminals: [{ id: 'launcher-terminal' }] }) }) }),
    now: () => clock,
    pause: async ms => { clock += ms; },
    maxMs: 20000,
    log: message => messages.push(message),
  });
  assert.equal(ready, false);
  assert.match(messages[0], /1 Desktop terminal; close Desktop terminals/);
  assert.match(messages.at(-1), /timed out; service was left untouched/);
  assert.equal(messages.length, 2);
});

test('closing the launcher terminal permits activation only after a fresh, uninterrupted idle period', async () => {
  let clock = 0;
  const ready = await waitForIdle({
    activity: async () => ({ known: clock !== 10000, busy: clock < 5000 ? 1 : 0 }),
    now: () => clock,
    pause: async ms => { clock += ms; },
    log: () => {},
    maxMs: 45000, idleMs: 15000, pollMs: 5000,
  });
  assert.equal(ready, true);
  assert.equal(clock, 30000);
});

test('idle Desktop terminals marked busy:false do not block reload while active ones still do', async () => {
  const idleState = await assistantActivity('http://localhost:3000', {
    fetchImpl: fixture({ '/local/status': () => reply({ terminals: [{ id: 'idle-shell', busy: false }] }) }),
  });
  assert.equal(idleState.known, true);
  assert.equal(idleState.busy, 0);

  const busyState = await assistantActivity('http://localhost:3000', {
    fetchImpl: fixture({ '/local/status': () => reply({ terminals: [{ id: 'idle-shell', busy: false }, { id: 'running-cmd', busy: true }] }) }),
  });
  assert.equal(busyState.known, true);
  assert.equal(busyState.busy, 1);
});
