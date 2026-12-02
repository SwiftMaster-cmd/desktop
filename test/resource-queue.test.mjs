import test from 'node:test';
import assert from 'node:assert/strict';
import { startResourceQueue } from '../local-host/resource-queue.mjs';

test('allowance recovery waits for interactive work, resumes one authorized run, and ignores owner pauses',async t=>{
  let busy=true,version=1;const controls=[],decisions=[];
  const runs=[
    {id:'owner-paused',objectiveId:'obj',status:'paused',reason:'Paused by owner.'},
    {id:'allowance-paused',objectiveId:'obj',status:'paused',reason:'Waiting',resourceWait:{agent:'codex',kind:'development',since:'2026-12-02T10:00:00Z'}},
    {id:'allowance-later',objectiveId:'obj',status:'paused',reason:'Waiting',resourceWait:{agent:'claude',kind:'development',since:'2026-12-02T11:00:00Z'}},
  ];
  const queue=startResourceQueue({intervalMs:3600000,isAgentBusy:async()=>busy,
    allocator:{setQueueSource(){},decide:async input=>{decisions.push(input);return {choice:input.providers[0]};}},
    engine:{snapshot:()=>({state:{version,objectives:[{id:'obj',title:'Approved work'}],runs}}),control:async input=>{controls.push(input);runs.find(r=>r.id===input.runId).status='queued';version++;}},
  });t.after(()=>queue.stop());
  assert.equal(queue.waiting().length,2);await queue.tick();assert.equal(controls.length,0);assert.equal(decisions.length,0);
  busy=false;await queue.tick();assert.equal(controls.length,1);assert.equal(controls[0].runId,'allowance-paused');assert.equal(controls[0].action,'resume');assert.equal(controls[0].expectedVersion,1);
  await queue.tick();assert.equal(controls.length,2);assert.equal(controls[1].runId,'allowance-later');assert.ok(controls.every(c=>c.runId!=='owner-paused'));
});

test('no allowance and failed idle observation keep recovery paused',async t=>{
  let failIdle=false;const controls=[];
  const queue=startResourceQueue({intervalMs:3600000,isAgentBusy:async()=>{if(failIdle)throw Error('No evidence');return false;},allocator:{setQueueSource(){},decide:async()=>({choice:null})},engine:{snapshot:()=>({state:{version:1,objectives:[],runs:[{id:'waiting',status:'paused',resourceWait:{agent:'codex',kind:'development',since:'2026-12-02T10:00:00Z'}}]}}),control:async input=>controls.push(input)}});
  t.after(()=>queue.stop());await queue.tick();failIdle=true;await queue.tick();assert.equal(controls.length,0);
});
