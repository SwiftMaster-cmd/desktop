import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough,Readable} from 'node:stream';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCodexChatBridge} from '../local-host/codex-chat-bridge.mjs';

const session='01a238a6-12ca-7260-96bc-fc4b099ce23c';
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'codex-access-')),spawns=[],prepared=[];
 await mkdir(join(dir,'codex-chat'));
 const coordination={attachProcess(){},update(){},finish(){}};
 const agentLaunches={coordination,async prepare(input){prepared.push(input);return {task:{id:'test-task'},workspace:{cwd:dir,sourceCwd:dir,isolated:false},instructions:'Synthetic test',processEnv:{}};}};
 const handler=createCodexChatBridge({DATA_DIR:dir},{agentLaunches,spawnProcess:(bin,args)=>{
  spawns.push(args);const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
  child.stdin.on('finish',()=>setImmediate(()=>{child.stdout.write(JSON.stringify({type:'thread.started',thread_id:session})+'\n');child.stdout.write(JSON.stringify({type:'item.completed',item:{id:'reply',type:'agent_message',text:'Synthetic complete reply.'}})+'\n');child.emit('close',0);}));return child;
 }});
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const request=async(body,headers={})=>{
  const req=Readable.from([Buffer.from(JSON.stringify(body))]);Object.assign(req,{url:'/local/codexchat',method:'POST',headers:{host:'localhost:3000',origin:'http://localhost:3000',...headers},socket:{remoteAddress:'127.0.0.1'}});
  let finish;const done=new Promise(resolve=>{finish=resolve;});
  const res={raw:'',writeHead(status){this.status=status;this.headersSent=true;},write(s){this.raw+=s;},end(s=''){this.raw+=s;this.writableEnded=true;finish();}};
  await handler(req,res);await done;return {...res,events:res.status===200?res.raw.trim().split('\n').map(JSON.parse):[]};
 };
 return {dir,spawns,prepared,request,async access(value){await writeFile(join(dir,'codex-chat','access.json'),typeof value==='string'?value:JSON.stringify(value));},async index(){return JSON.parse(await readFile(join(dir,'codex-chat','sessions.json'),'utf8'));}};
}

test('only explicit Full access uses the full sandbox; other modes retain their limits',async t=>{
 const f=await fixture(t);
 for(const [mode,sandbox] of [['plan','read-only'],['default','read-only'],['acceptEdits','workspace-write'],['auto','workspace-write'],['bypassPermissions','danger-full-access'],['unknown','read-only'],['__proto__','read-only']]){
  const result=await f.request({prompt:'Synthetic access check',mode});
  assert.equal(result.status,200);assert.ok(f.spawns.at(-1).includes('sandbox_mode="'+sandbox+'"'));assert.ok(f.spawns.at(-1).includes('approval_policy="never"'));
  assert.equal(result.events[0].effectiveSandbox,sandbox);assert.equal(f.prepared.at(-1).mode,sandbox);
 }
});

test('host opt-in enables Auto for new and resumed turns, with truthful mode persistence',async t=>{
 const f=await fixture(t);await f.access({schema:1,autoFullAccess:true});
 let result=await f.request({prompt:'Synthetic first turn',mode:'auto'});
 assert.equal(result.events[0].mode,'bypassPermissions');assert.equal(result.events[0].requestedMode,'auto');
 assert.equal((await f.index())[0].mode,'danger-full-access');
 result=await f.request({sessionId:session,prompt:'Synthetic resumed turn',mode:'acceptEdits'});
 assert.ok(f.spawns.at(-1).includes('resume'));assert.equal(result.events[0].effectiveSandbox,'workspace-write');
 assert.equal((await f.index())[0].mode,'workspace-write');
 result=await f.request({sessionId:session,prompt:'Synthetic full resumed turn',mode:'auto'});
 assert.equal(result.events[0].effectiveSandbox,'danger-full-access');assert.equal((await f.index())[0].mode,'danger-full-access');
 result=await f.request({sessionId:session,prompt:'Synthetic read-only turn',mode:'plan'});
 assert.equal(result.events[0].effectiveSandbox,'read-only');
});

test('invalid or disabled host opt-in cannot enable full access, and cross-site requests cannot launch it',async t=>{
 const f=await fixture(t);
 for(const access of ['broken',{schema:2,autoFullAccess:true},{schema:1,autoFullAccess:'true'},{schema:1,autoFullAccess:false}]){
  await f.access(access);const result=await f.request({prompt:'Synthetic auto',mode:'auto'});assert.equal(result.events[0].effectiveSandbox,'workspace-write');
 }
 const count=f.spawns.length;assert.equal((await f.request({prompt:'Synthetic full',mode:'bypassPermissions'},{origin:'http://evil.test'})).status,403);assert.equal(f.spawns.length,count);
});
