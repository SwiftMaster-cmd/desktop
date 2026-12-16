import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publishCompletedBuild, completedBuild, createAutoRefresh, sourceFingerprint } from '../local-host/auto-refresh.mjs';
test('completed builds are published atomically and missing, malformed or changed outputs cannot authorize refresh',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'completed-build-'));t.after(()=>rm(dir,{recursive:true,force:true}));await mkdir(join(dir,'server'));
  assert.equal(await completedBuild(dir),null);await assert.rejects(publishCompletedBuild(dir));
  for(const f of ['server/index.js','app.mjs','style.css'])await writeFile(join(dir,f),f);
  const marker=await publishCompletedBuild(dir);assert.deepEqual(await completedBuild(dir),marker);
  await writeFile(join(dir,'app.mjs'),'partial rebuild');assert.equal(await completedBuild(dir),null);
  await writeFile(join(dir,'build-ready.json'),'broken');assert.equal(await completedBuild(dir),null);
});
function fixture(){let build={id:'old'},clock=0,state={known:true,busy:0},restarts=0;const monitor=createAutoRefresh({bootId:'old',readBuild:async()=>build,activity:async()=>state,now:()=>clock,idleMs:15000,restart:async()=>{restarts++;}});return {monitor,setBuild:b=>{build=b;},setState:s=>{state=s;},advance:ms=>{clock+=ms;},get restarts(){return restarts;}};}
test('new builds wait for all assistants to be idle, reset on activity, and refresh exactly once',async()=>{
  const f=fixture();await f.monitor.tick();assert.equal(f.restarts,0);f.setBuild({id:'new'});await f.monitor.tick();f.advance(14000);await f.monitor.tick();assert.equal(f.restarts,0);
  f.setState({known:true,busy:1});await f.monitor.tick();f.advance(1000);f.setState({known:true,busy:0});await f.monitor.tick();f.advance(15000);await f.monitor.tick();await f.monitor.tick();assert.equal(f.restarts,1);
});
test('unknown observations and unfinished builds never count as idle; later complete builds coalesce',async()=>{
  const f=fixture();f.setBuild({id:'first'});f.setState({known:false,busy:0});await f.monitor.tick();f.advance(60000);await f.monitor.tick();assert.equal(f.restarts,0);
  f.setState({known:true,busy:0});await f.monitor.tick();f.advance(15000);f.setBuild(null);await f.monitor.tick();assert.equal(f.restarts,0);
  f.setBuild({id:'latest'});await f.monitor.tick();f.advance(15000);await f.monitor.tick();assert.equal(f.restarts,1);assert.equal(f.monitor.status().pendingBuildId,'latest');
});
test('closing while observation is pending prevents a refresh',async()=>{
  let release,restarts=0;const monitor=createAutoRefresh({bootId:'old',idleMs:0,readBuild:async()=>({id:'new'}),activity:()=>new Promise(r=>{release=r;}),restart:()=>restarts++});
  const tick=monitor.tick();await new Promise(r=>setImmediate(r));monitor.close();release({known:true,busy:0});await tick;assert.equal(restarts,0);
});
test('work arriving at the final restart guard defers activation and requires a fresh idle period',async()=>{
  let clock=0,attempts=0;const monitor=createAutoRefresh({bootId:'old',readBuild:async()=>({id:'new'}),activity:async()=>({known:true,busy:0}),now:()=>clock,idleMs:15000,restart:()=>{if(++attempts===1)throw Error('New work arrived; defer refresh.');}});
  await monitor.tick();clock=15000;await monitor.tick();assert.equal(attempts,1);assert.match(monitor.status().error,/New work arrived/);
  clock=30000;await monitor.tick();assert.equal(attempts,1);clock=45000;await monitor.tick();assert.equal(attempts,2);
});

test('idle polling avoids repeatedly hashing bundles but verifies a new build and rechecks before activation',async()=>{
  let build={id:'old'},clock=0,restarts=0;const reads=[];
  const monitor=createAutoRefresh({bootId:'old',readBuild:async opts=>{reads.push(opts.verifyOutputs);return build;},activity:async()=>({known:true,busy:0}),now:()=>clock,idleMs:15000,restart:()=>restarts++});
  await monitor.tick();await monitor.tick();assert.deepEqual(reads,[false,false]);build={id:'new'};reads.length=0;await monitor.tick();assert.deepEqual(reads,[false,true]);
  reads.length=0;clock=5000;await monitor.tick();assert.deepEqual(reads,[false]);reads.length=0;clock=15000;await monitor.tick();assert.deepEqual(reads,[false,true]);assert.equal(restarts,1);
});

test('outputs changed after initial validation cannot be activated under an older build marker',async()=>{
  let valid=true,clock=0,restarts=0;const monitor=createAutoRefresh({bootId:'old',readBuild:async opts=>opts.verifyOutputs&&!valid?null:{id:'new'},activity:async()=>({known:true,busy:0}),now:()=>clock,idleMs:15000,restart:()=>restarts++});
  await monitor.tick();valid=false;clock=15000;await monitor.tick();assert.equal(restarts,0);
});

function manualFixture(){let build={id:'old'},state={known:true,busy:0},calls=[],fail=null;const monitor=createAutoRefresh({bootId:'old',manual:true,readBuild:async()=>build,activity:async()=>state,restart:async o=>{if(fail)throw fail;calls.push(o);}});return {monitor,calls,setBuild:b=>{build=b;},setState:s=>{state=s;},failWith:e=>{fail=e;}};}
test('manual mode shows a pending build with checks and never restarts on its own',async()=>{
  const f=manualFixture();await f.monitor.tick();assert.equal(f.monitor.status().state,'current');assert.equal(f.monitor.status().canApply,false);
  f.setBuild({id:'a'.repeat(36),completedAt:'2026-12-02T00:00:00Z'});await f.monitor.tick();await f.monitor.tick();
  const s=f.monitor.status();assert.equal(s.state,'ready-to-apply');assert.equal(s.mode,'manual');assert.equal(s.canApply,true);assert.equal(s.safe,true);assert.equal(s.checks.length,2);assert.equal(f.calls.length,0);
});
test('manual apply refuses while work is active or unverified unless forced, and reports why',async()=>{
  const f=manualFixture();f.setBuild({id:'b'.repeat(36)});await f.monitor.tick();
  f.setState({known:true,busy:2,sources:[{path:'/local/claude/sessions',known:true,busy:2}]});
  let r=await f.monitor.apply();assert.equal(r.ok,false);assert.equal(r.code,'work-active');assert.match(r.error,/Claude turn/);assert.equal(f.calls.length,0);
  f.setState({known:false,busy:0,sources:[]});r=await f.monitor.apply();assert.equal(r.code,'unverified');assert.equal(f.calls.length,0);
  r=await f.monitor.apply({force:true});assert.equal(r.ok,true);assert.equal(r.forced,true);assert.deepEqual(f.calls,[{force:true}]);assert.equal(f.monitor.status().state,'restarting');
});
test('manual apply handles idle, nothing pending, a refused restart and a failed check',async()=>{
  const f=manualFixture();let r=await f.monitor.apply();assert.equal(r.code,'nothing-pending');
  f.setBuild({id:'c'.repeat(36)});f.failWith(Error('New work arrived'));r=await f.monitor.apply();assert.equal(r.code,'restart-refused');assert.match(f.monitor.status().error,/New work/);assert.equal(f.monitor.status().canApply,true);
  f.failWith(null);r=await f.monitor.apply();assert.equal(r.ok,true);assert.equal(r.forced,false);
  const g=createAutoRefresh({bootId:'old',manual:true,readBuild:async()=>{throw Error('disk gone');},activity:async()=>({known:true,busy:0}),restart:async()=>{}});
  r=await g.apply();assert.equal(r.code,'check-failed');assert.match(r.error,/disk gone/);
});

test('sourceFingerprint detects local-host .mjs edits and rejects empty files during verification',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'src-fp-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'a.mjs'),'export const a = 1;\n');
  const first=await sourceFingerprint(dir);assert.ok(first);
  await writeFile(join(dir,'a.mjs'),'export const a = 222;\n');
  const second=await sourceFingerprint(dir);assert.ok(second);assert.notEqual(second,first);
  await writeFile(join(dir,'a.mjs'),'');
  assert.equal(await sourceFingerprint(dir,{verifyOutputs:true}),null,'empty file fails verification');
});

test('manual apply waits for an in-flight background tick instead of rejecting with busy',async()=>{
  let releaseTick,calls=0,restarts=[];
  const monitor=createAutoRefresh({
    bootId:'old',
    manual:false,
    idleMs:15000,
    readBuild:async()=>({id:'d'.repeat(36)}),
    activity:async()=>{
      if(++calls===1)return new Promise(r=>{releaseTick=()=>r({known:true,busy:1,sources:[{path:'/local/status',known:true,busy:1}]});});
      return {known:true,busy:1,sources:[{path:'/local/status',known:true,busy:1}]};
    },
    restart:async o=>{restarts.push(o);},
  });
  const pendingTick=monitor.tick();
  await new Promise(r=>setImmediate(r));
  const applyPromise=monitor.apply({force:true});
  releaseTick();
  const [res]=await Promise.all([applyPromise,pendingTick]);
  assert.equal(res.ok,true);
  assert.equal(res.forced,true);
  assert.deepEqual(restarts,[{force:true}]);
});
