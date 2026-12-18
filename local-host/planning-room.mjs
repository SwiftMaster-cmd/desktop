import {EventEmitter} from 'node:events';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {PlanningProviders,planDirFor} from './planning-providers.mjs';
const ID=/^[a-zA-Z0-9_-]{1,100}$/;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const now=()=>new Date().toISOString();
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clone=v=>structuredClone(v);
const limit=room=>room.messages.length<=200&&room.rounds.length<=100&&room.messages.reduce((n,m)=>n+m.text.length,0)<=100000;
export class PlanningRoom extends EventEmitter{
 constructor(env,{providers=new PlanningProviders(env)}={}){super();this.file=join(env.DATA_DIR,'view-store','planning.json');this.providers=providers;this.chain=Promise.resolve();this.active=new Map();this.opening=null;this.closed=false;}
 async load(){if(this.data)return this.data;let data;try{data=JSON.parse(await readFile(this.file,'utf8'));}catch(e){if(e.code!=='ENOENT')fail(503,'Planning history could not be read. It was left intact.');data={schema:1,rooms:[]};}if(data.schema!==1||!Array.isArray(data.rooms)||data.rooms.some(r=>!ID.test(r.id)||!Number.isInteger(r.version)||!Array.isArray(r.messages)||!Array.isArray(r.rounds)||r.messages.some(m=>!['you','codex','claude','grok','antigravity','development'].includes(m.author)||typeof m.text!=='string')))fail(503,'Planning history needs repair. It was left intact.');let recovered=false;for(const room of data.rooms)for(const round of room.rounds)if(['queued','running'].includes(round.status)){round.status='interrupted';round.finishedAt=now();for(const step of round.steps)if(['queued','thinking'].includes(step.status)){step.status=step.status==='thinking'?'uncertain':'deferred';step.error='The laptop service restarted. No response was automatically retried.';}room.version++;recovered=true;}if(recovered)await this.write(data);this.data=data;return data;}
 async write(data){const text=JSON.stringify(data,null,1);if(Buffer.byteLength(text)>4000000)fail(413,'Saved planning history is full. No conversations were deleted.');await mkdir(dirname(this.file),{recursive:true,mode:0o700});await writeFile(this.file+'.tmp',text,{mode:0o600});await rename(this.file+'.tmp',this.file);}
 transaction(fn){const work=this.chain.then(async()=>{const data=clone(await this.load());const result=await fn(data);await this.write(data);this.data=data;return result;});this.chain=work.catch(()=>{});return work;}
 find(data,id){if(!ID.test(id??''))fail(400,'Choose a valid planning conversation.');const r=data.rooms.find(r=>r.id===id);if(!r)fail(404,'Planning conversation not found.');return r;}
 snapshot(room){return {...clone(room),live:this.active.get(room.id)?.live??null};}
 async list(){await this.chain;return (await this.load()).rooms.map(({id,title,updatedAt,version})=>({id,title,updatedAt,version,running:this.active.has(id)})).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));}
 async get(id){await this.chain;return this.snapshot(this.find(await this.load(),id));}
 async create(){return this.transaction(data=>{if(data.rooms.length>=50)fail(413,'The planning room limit has been reached. Existing conversations remain saved.');const room={id:randomUUID(),title:'New planning chat',version:1,createdAt:now(),updatedAt:now(),messages:[],rounds:[]};data.rooms.push(room);return this.snapshot(room);});}
 // Only the server calls this after the durable Development queue has accepted the request.
 async recordHandoff({roomId,requestId,prompt,text}){return this.transaction(data=>{const r=this.find(data,roomId);if(!ID.test(requestId??'')||typeof prompt!=='string'||typeof text!=='string')fail(400,'Invalid handoff receipt.');if(r.messages.some(m=>m.handoffRequestId===requestId))return this.snapshot(r);const createdAt=now();r.messages.push({id:randomUUID(),author:'you',text:prompt,createdAt,handoffRequestId:requestId},{id:randomUUID(),author:'development',text,createdAt,handoffRequestId:requestId});if(!limit(r))fail(413,'The queue receipt is saved in Development, but this conversation history is full.');r.version++;r.updatedAt=createdAt;return this.snapshot(r);});}
 publish(roomId,type,value={}){this.emit('event',{roomId,type,...value});}
 async recordDevelopmentFeedback({roomId,runId,signature,text}){return this.transaction(data=>{
  const r=this.find(data,roomId);if(!ID.test(runId??'')||!/^\w{64}$/.test(signature??'')||typeof text!=='string'||text.length>12000)fail(400,'Invalid development feedback.');
  let message=r.messages.find(m=>m.developmentRunId===runId);
  if(message?.resultSignature===signature)return{messageId:message.id};
  const createdAt=now();if(!message){message={id:randomUUID(),author:'development',developmentRunId:runId,createdAt};r.messages.push(message);}
  Object.assign(message,{text,resultSignature:signature,updatedAt:createdAt});if(!limit(r))fail(413,'Together history is full; development receipts remain in the execution archive.');
  r.version++;r.updatedAt=createdAt;return{messageId:message.id};
 });}
 async submit(input){
  if(!input||Object.keys(input).some(k=>!['roomId','requestId','expectedVersion','prompt','target'].includes(k))||!ID.test(input.requestId??'')||typeof input.prompt!=='string'||input.prompt.length>10000||!['flow','both','codex','claude','grok','antigravity'].includes(input.target)||!Number.isInteger(input.expectedVersion))fail(400,'Choose participants and send a message up to 10000 characters.');
  // Hold the door until this round is actually running, so two sends at once cannot both start. A later message can still cut in once someone is speaking.
  if(this.opening&&this.opening!==input.requestId)fail(409,'A planning round is already in progress. Wait or stop it first.');
  const owned=!this.opening;if(owned)this.opening=input.requestId;
  try{
  // A new message cuts off whoever is speaking in this room and starts the flow over. A repeat of the same request does not.
  let expectedVersion=input.expectedVersion;
  if(input.prompt.trim()){const current=await this.get(input.roomId);if(!current.rounds.some(a=>a.id===input.requestId)&&this.active.has(current.id)){await this.interrupt(current.id);expectedVersion=(await this.get(current.id)).version;}}
  let launch=false,roundId;const room=await this.transaction(data=>{const r=this.find(data,input.roomId),fingerprint=hash([input.prompt.trim(),input.target]),old=r.rounds.find(a=>a.id===input.requestId);if(old){if(old.fingerprint!==fingerprint)fail(409,'This request ID belongs to a different message.');return this.snapshot(r);}if(Buffer.byteLength(JSON.stringify(data))>3700000)fail(413,'Saved planning history is nearly full. No new model call was started.');if(this.closed)fail(503,'Planning is shutting down. No new round was started.');if(this.active.size||data.rooms.some(room=>room.rounds.some(round=>['queued','running'].includes(round.status))))fail(409,'A planning round is already in progress. Wait or stop it first.');if(r.version!==expectedVersion)fail(409,'This conversation changed. Reopen it before sending.');if(!input.prompt.trim()&&!r.messages.length)fail(400,'Bring an idea before asking for a discussion.');if(input.prompt.trim())r.messages.push({id:randomUUID(),author:'you',text:input.prompt.trim(),createdAt:now()});if(!limit(r)||r.messages.reduce((n,m)=>n+m.text.length,0)>68000||r.rounds.length>=100||r.messages.length>197)fail(413,'This conversation has reached its context limit. Start a new planning chat; its full history remains saved.');const order=input.target==='flow'||input.target==='both'?['claude','grok','antigravity','codex']:[input.target];roundId=input.requestId;r.rounds.push({id:roundId,fingerprint,followup:!input.prompt.trim(),status:'queued',createdAt:now(),steps:order.map(speaker=>({speaker,status:'queued'}))});r.version++;r.updatedAt=now();if(r.title==='New planning chat')r.title=r.messages[0].text.replace(/\s+/g,' ').slice(0,70);launch=true;return this.snapshot(r);});
  if(launch){let settle;const run={roundId,abort:new AbortController(),live:null,done:new Promise(r=>{settle=r;})};this.active.set(room.id,run);this.execute(room.id,run).catch(()=>{this.publish(room.id,'error',{message:'The round could not be saved completely. Reopen the conversation before asking again.'});}).finally(()=>{this.active.delete(room.id);settle();this.get(room.id).then(room=>this.publish(room.id,'snapshot',{room})).catch(()=>{});});}
  return launch?{...room,live:{roundId,status:'queued'}}:room;
  }finally{if(owned)this.opening=null;}
 }
 async editRound(id,run,fn){const room=await this.transaction(data=>{const r=this.find(data,id),round=r.rounds.find(a=>a.id===run.roundId);fn(r,round);r.version++;r.updatedAt=now();return this.snapshot(r);});this.publish(id,'snapshot',{room});return room;}
 async execute(id,run){let room=await this.get(id),round=room.rounds.find(r=>r.id===run.roundId);
  // Each room keeps one shared PLAN.md folder for its whole life (named once, from its first title).
  if(!room.planDir)room=await this.editRound(id,run,(r)=>{r.planDir=planDirFor(r.id,r.title);});
  // Every responder works at the same time from the same transcript, as its own process, and posts its own message. No chain.
  const base=room;await Promise.all(round.steps.map(async(step,i)=>{let room=base;
   if(run.abort.signal.aborted)return;const speaker=step.speaker;run.live={roundId:run.roundId,speaker,text:'',status:'thinking'};
   room=await this.editRound(id,run,(r,a)=>{a.status='running';a.steps[i].status='thinking';a.steps[i].startedAt=now();});
   try{const result=await this.providers.run({speaker,messages:room.messages,followup:round.followup,signal:run.abort.signal,planDir:room.planDir,title:room.title,onActivity:label=>{if(run.abort.signal.aborted)return;run.live={...run.live,activity:label};this.publish(id,'activity',{speaker,label});},onDelta:text=>{if(run.abort.signal.aborted)return;run.live={...run.live,text};this.publish(id,'delta',{live:run.live});}});if(run.abort.signal.aborted)return;if(typeof result.text!=='string'||!result.text.trim()||result.text.length>16000)throw Error('No bounded complete reply was confirmed.');if(speaker==='grok'&&/^\s*PASS\W*$/i.test(result.text)){room=await this.editRound(id,run,(r,a)=>{a.steps[i]={...a.steps[i],status:'completed',finishedAt:now(),method:result.method,passed:true};});return;}room=await this.editRound(id,run,(r,a)=>{r.messages.push({id:randomUUID(),roundId:run.roundId,author:speaker,text:result.text,createdAt:now()});a.steps[i]={...a.steps[i],status:'completed',finishedAt:now(),method:result.method};});}
   catch(e){if(run.abort.signal.aborted)return;room=await this.editRound(id,run,(r,a)=>{a.steps[i]={...a.steps[i],status:'failed',finishedAt:now(),error:String(e.message).slice(0,350)};});}
  }));
  run.live=null;await this.editRound(id,run,(r,a)=>{if(run.abort.signal.aborted){a.status='stopped';for(const step of a.steps)if(['queued','thinking'].includes(step.status))step.status=step.status==='thinking'?'stopped':'deferred';}else{const count=a.steps.filter(s=>s.status==='completed').length;a.status=count===a.steps.length?'completed':count?'partial':'failed';}a.finishedAt=now();});
 }
 async interrupt(id){const run=this.active.get((await this.get(id)).id);if(!run)return false;run.abort.abort();await run.done;return true;}
 async stop(id,roundId){const r=await this.get(id),run=this.active.get(r.id);if(!run||(roundId&&run.roundId!==roundId))fail(409,'This planning round is no longer active.');run.abort.abort();return {ok:true};}
 async stopMatching({roomId,roundId}={}){if(roomId&&this.active.has(roomId))return this.stop(roomId,this.active.get(roomId).roundId);if(roundId){for(const [id,run] of this.active)if(run.roundId===roundId)return this.stop(id,roundId);}return {ok:false};}
 close(){this.closed=true;for(const run of this.active.values())run.abort.abort();this.providers.close?.();}
}
