import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,writeFile,readFile,rm,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DevelopmentEngine} from '../local-host/development-engine.mjs';
import {PlanningRoom} from '../local-host/planning-room.mjs';
import {createTogetherBridge} from '../local-host/together-bridge.mjs';
import {DEVELOPMENT_LOOP_STEPS} from '../local-host/development-loop.mjs';

const exec=promisify(execFile),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const git=async(cwd,...args)=>(await exec('git',['-C',cwd,...args],{encoding:'utf8'})).stdout.trim();
async function until(fn){for(let i=0;i<800;i++){const value=await fn();if(value)return value;await sleep(10);}throw Error('Loop did not settle.');}
async function fixture(t,{manual=false,integration='1'}={}){
 const root=await mkdtemp(join(tmpdir(),'nine-step-loop-')),repo=join(root,'source'),remote=join(root,'origin.git'),privateDir=join(root,'private'),planDir=join(root,'plan');
 await exec('git',['init','-b','main',repo]);await writeFile(join(repo,'README.md'),'Baseline\n');await git(repo,'add','.');await git(repo,'-c','user.name=Test','-c','user.email=test@localhost','commit','-m','Baseline');
 await exec('git',['init','--bare',remote]);await git(repo,'remote','add','origin',remote);await git(repo,'push','origin','main');await mkdir(planDir);
 const planningCalls=[],stageCalls=[];
 const plan='## Goal\nCreate a verified isolated artifact.\n## Context found\nREADME.md is the baseline.\n## Decisions\nKeep all work bounded to feature.txt.\n## Tasks\n- [ ] T1: Add feature.txt. Verify: '+(manual?'Owner confirms the feature.':'file feature.txt')+'\n';
 const room=new PlanningRoom({DATA_DIR:privateDir},{providers:{async run(input){planningCalls.push(input.messages);await writeFile(join(planDir,'PLAN.md'),plan);return{text:'The bounded plan is ready.',method:'synthetic-planning'};}}});
 const created=await room.create();await room.transaction(data=>{data.rooms[0].planDir=planDir;});
 const provider={async run({context,workspace}){stageCalls.push(context);if(context.stage.type==='E')await writeFile(join(workspace,'feature.txt'),'Verified feature\n');if(context.stage.type==='R')assert.equal(await readFile(join(workspace,'feature.txt'),'utf8'),'Verified feature\n');return{result:{workPerformed:'Bounded fixture work',discoveries:[],decisions:[],changes:context.stage.type==='E'?['feature.txt']:[],tests:[],unresolvedIssues:[],resources:{measured:null,estimated:null},recommendedNextAction:'continue'},measured:null};}};
 const engine=new DevelopmentEngine({DATA_DIR:privateDir,AUTO_INTEGRATE:integration,AUTO_PUSH:'1'},{providers:provider});
 const handler=createTogetherBridge({DATA_DIR:privateDir},{room,repoPath:repo,handoffOptions:{intervalMs:3600000,allocator:{decide:async()=>({choice:'codex',options:[{provider:'codex',allowed:true,evidence:'fixture',headroom:80,reasons:[]}]})}}});handler.setEngine(engine);
 const server=createServer((req,res)=>handler(req,res));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));handler.close();await engine.close();for(let i=0;i<500&&engine.active.size;i++)await sleep(10);engine.db.close();engine.coordination.close();await rm(root,{recursive:true,force:true});});
 const post=async(path,body)=>{const response=await fetch(base+path,{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify(body)});const text=await response.text();return{status:response.status,text,json:response.headers.get('content-type')?.includes('ndjson')?null:JSON.parse(text)};};
 const prepare=()=>post('/local/together',{sessionId:created.id,prompt:'Plan a tiny feature that can be independently verified.'});
 const send=(release={integrate:true,push:true},requestId='nine-step-handoff')=>post('/local/together/handoff',{sessionId:created.id,requestId,release});
 const run=()=>engine.read().runs[0];
 return{root,repo,remote,privateDir,engine,room,handler,provider,roomId:created.id,planningCalls,stageCalls,post,prepare,send,run};
}

test('all nine connections work over HTTP through real Git verification, integration, local push and next-round feedback',async t=>{
 const f=await fixture(t);assert.equal(DEVELOPMENT_LOOP_STEPS.length,9);
 assert.equal((await f.prepare()).status,200);assert.equal(f.planningCalls.length,2);assert.match(await readFile(join((await f.room.get(f.roomId)).planDir,'PLAN.md'),'utf8'),/feature.txt/);
 const sent=await f.send();assert.equal(sent.status,200);const job=sent.json.handoffs[0];assert.ok(job.objectiveId);assert.ok(job.runId);
 await until(()=>f.run()?.push?.status==='pushed'&&!f.engine.releaseWork.size);
 await f.handler.flushFeedback();
 const run=f.run();assert.equal(run.status,'completed');assert.equal(run.acceptance.verified,true);assert.deepEqual(f.stageCalls.map(c=>c.stage.type),['P','E','R']);
 assert.ok(f.stageCalls.every(c=>c.runId===run.id&&c.cycle===1&&c.receipt.id===c.stage.id&&c.branch===run.branch),'ledger attribution follows the actual run/cycle/stage');
 assert.equal(await readFile(join(f.repo,'feature.txt'),'utf8'),'Verified feature\n');
 assert.equal(await git(f.remote,'rev-parse','refs/heads/main'),run.reconciliation.commit);assert.equal(run.push.commit,run.reconciliation.commit);
 const checked=await f.post('/local/together/handoffs/check',{sessionId:f.roomId,id:job.id});
 assert.ok(checked.json.handoffs[0].loop.steps.every(step=>['passed','recorded'].includes(step.status)),JSON.stringify(checked.json.handoffs[0].loop));
 assert.equal(checked.json.handoffs[0].loop.runtimeVerified,false,'local integration and push cannot claim a runtime deployment');
 const messages=(await f.room.get(f.roomId)).messages.filter(m=>m.developmentRunId===run.id);assert.equal(messages.length,1);assert.match(messages[0].text,/Pushed/);
 await f.handler.flushFeedback();assert.equal((await f.room.get(f.roomId)).messages.filter(m=>m.developmentRunId===run.id).length,1);
 assert.equal((await f.post('/local/together',{sessionId:f.roomId,prompt:'Use the development result to plan the next step.'})).status,200);
 assert.ok(f.planningCalls.at(-1).some(m=>m.developmentRunId===run.id&&m.text.includes(run.push.commit)));
 const repeated=await f.send({push:true,integrate:true});assert.equal(repeated.status,200);assert.equal(f.engine.read().runs.length,1);
 assert.equal((await f.send({integrate:false,push:false})).status,409,'retry cannot substitute release authority');
});

test('ordinary handoff never inherits host automatic release permission',async t=>{
 const f=await fixture(t);await f.prepare();const head=await git(f.repo,'rev-parse','HEAD');await f.send({integrate:false,push:false});
 await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);await sleep(650);await f.handler.flushFeedback();
 assert.equal(f.run().reconciliation,undefined);assert.equal(f.run().push,undefined);assert.equal(await git(f.repo,'rev-parse','HEAD'),head);
 const feedback=(await f.room.get(f.roomId)).messages.find(m=>m.developmentRunId===f.run().id);assert.match(feedback.text,/Integration has not completed/);
});

test('owner manual acceptance reconnects to release and updates one durable feedback receipt',async t=>{
 const f=await fixture(t,{manual:true});await f.prepare();await f.send();
 await until(()=>f.run()?.acceptance?.status==='manual-required'&&!f.engine.active.size);await f.handler.flushFeedback();
 const original=(await f.room.get(f.roomId)).messages.find(m=>m.developmentRunId===f.run().id);
 const run=f.run(),criterion=f.engine.read().objectives[0].acceptanceCriteria[0];
 await f.engine.control({runId:run.id,action:'attestAcceptance',criterionId:criterion.id,evidence:'Owner inspected feature.txt in the disposable fixture.',expectedVersion:f.engine.read().version,requestId:'manual-nine-step-evidence'});
 await until(()=>f.run()?.push?.status==='pushed'&&!f.engine.releaseWork.size);await f.handler.flushFeedback();
 const feedback=(await f.room.get(f.roomId)).messages.filter(m=>m.developmentRunId===run.id);
 assert.equal(feedback.length,1);assert.equal(feedback[0].id,original.id);assert.match(feedback[0].text,/Pushed/);
});

test('completed run recovery resumes only authorized release, without replaying provider stages',async t=>{
 const f=await fixture(t,{integration:'0'});await f.prepare();await f.send();await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);
 assert.equal(f.run().reconciliation,undefined);const calls=f.stageCalls.length;
 f.engine.env.AUTO_INTEGRATE='1';await f.engine.recover();await until(()=>f.run()?.push?.status==='pushed'&&!f.engine.releaseWork.size);
 assert.equal(f.stageCalls.length,calls);const commit=f.run().push.commit;
 await f.engine.recover();await sleep(650);assert.equal(f.run().push.commit,commit);assert.equal(f.stageCalls.length,calls);
});

test('push failure stays visible and can recover without a second integration or provider call',async t=>{
 const f=await fixture(t,{integration:'0'});await f.prepare();await f.send();await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);
 await rename(f.remote,f.remote+'.offline');f.engine.env.AUTO_INTEGRATE='1';await f.engine.integrateRun(f.run().id);
 assert.equal(f.run().reconciliation.status,'integrated');assert.equal(f.run().push.status,'failed');const commit=f.run().reconciliation.commit,calls=f.stageCalls.length;
 await rename(f.remote+'.offline',f.remote);await f.engine.integrateRun(f.run().id);await f.handler.flushFeedback();
 assert.equal(f.run().push.status,'pushed');assert.equal(f.run().reconciliation.commit,commit);assert.equal(f.stageCalls.length,calls);
});

test('feedback delivery failures are visible, retryable and never claim that the planning room received a result',async t=>{
 const f=await fixture(t);const record=f.room.recordDevelopmentFeedback.bind(f.room);f.room.recordDevelopmentFeedback=async()=>{throw Error('Planning history is full.');};
 await f.prepare();const sent=await f.send({integrate:false,push:false});await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);await f.handler.flushFeedback();
 assert.equal(f.run().feedback,undefined);assert.equal(f.run().feedbackError,'Planning history is full.');
 const version=f.engine.read().version;await f.handler.flushFeedback();assert.equal(f.engine.read().version,version,'unchanged delivery failures cannot create a snapshot/retry loop');
 const checked=await f.post('/local/together/handoffs/check',{sessionId:f.roomId,id:sent.json.handoffs[0].id});assert.equal(checked.json.handoffs[0].loop.steps.at(-1).status,'blocked');
 f.room.recordDevelopmentFeedback=record;await f.handler.flushFeedback();assert.ok(f.run().feedback.messageId);assert.equal(f.run().feedbackError,null);
});

test('release cannot silently publish to a different origin than the one captured at execution',async t=>{
 const f=await fixture(t,{integration:'0'});await f.prepare();await f.send();await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);
 const other=join(f.root,'different-origin.git');await exec('git',['init','--bare',other]);await git(f.repo,'remote','set-url','origin',other);
 f.engine.env.AUTO_INTEGRATE='1';await f.engine.integrateRun(f.run().id);
 assert.equal(f.run().push.status,'failed');assert.match(f.run().push.reason,/destination changed/);
 await assert.rejects(git(other,'rev-parse','refs/heads/main'));
});

test('push retry cannot publish unrelated source changes that arrived after verified integration',async t=>{
 const f=await fixture(t,{integration:'0'});await f.prepare();await f.send();await until(()=>f.run()?.status==='completed'&&!f.engine.active.size);
 const baseline=await git(f.remote,'rev-parse','refs/heads/main');await rename(f.remote,f.remote+'.offline');f.engine.env.AUTO_INTEGRATE='1';await f.engine.integrateRun(f.run().id);assert.equal(f.run().push.status,'failed');
 await rename(f.remote+'.offline',f.remote);await writeFile(join(f.repo,'owner.txt'),'Independent owner work\n');await git(f.repo,'add','owner.txt');await git(f.repo,'-c','user.name=Owner','-c','user.email=owner@localhost','commit','-m','Independent owner work');
 await f.engine.integrateRun(f.run().id);assert.equal(f.run().push.status,'failed');assert.match(f.run().push.reason,/source changed/);assert.equal(await git(f.remote,'rev-parse','refs/heads/main'),baseline);
});

test('a crash after push can recover its receipt without replaying stages or publishing a different commit',async t=>{
 const f=await fixture(t);await f.prepare();await f.send();await until(()=>f.run()?.push?.status==='pushed'&&!f.engine.releaseWork.size);
 const commit=f.run().push.commit,calls=f.stageCalls.length;
 await f.engine.transaction(state=>{const run=state.runs[0];delete run.push;run.integrating=true;run.releaseOwnerPid=99999999;run.releaseOwnerIdentity=null;});
 await f.engine.recover();await until(()=>f.run()?.push?.status==='pushed'&&!f.engine.releaseWork.size);
 assert.equal(f.run().push.commit,commit);assert.equal(await git(f.remote,'rev-parse','refs/heads/main'),commit);assert.equal(f.stageCalls.length,calls);
});

test('invalid release permission cannot propose objectives or launch any stage',async t=>{
 const f=await fixture(t);await f.prepare();
 for(const release of [{integrate:false,push:true},{integrate:true,push:true,deployment:true},null,{integrate:'yes',push:true}])assert.equal((await f.send(release)).status,400);
 assert.equal(f.engine.read().objectives.length,0);assert.equal(f.stageCalls.length,0);
});
