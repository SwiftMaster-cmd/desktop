#!/usr/bin/env node
// Run outside the service. Failed observations never count as an idle assistant.
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { writePart } from '../public/health-ops.mjs';

// Best effort: note the outcome in today's health-ops row. Never changes what the reload does.
async function noteReload(base, ok, r, {tries=1}={}) {
  for (let i = 0; i < tries; i++) {
    try { await writePart({ at: Date.now(), job: { reload: { t: Date.now(), ok, r } } }, { base }); return; }
    catch { if (i < tries - 1) await new Promise(res => setTimeout(res, 3000)); }
  }
}

export async function assistantActivity(base, {fetchImpl=fetch}={}) {
  const sources=[['/local/agents/tasks','tasks',r=>r.status==='running'],['/local/claude/sessions','sessions',r=>r.running],['/local/antigravity/sessions','sessions',r=>r.running],['/local/codexchat/sessions','sessions',r=>r.running],['/local/together/sessions','sessions',r=>r.running],['/local/ollama/sessions','sessions',r=>r.running],['/local/rooms/active','runs',()=>true],['/local/status','terminals',r=>r?.busy!==false]];
  const results=await Promise.all(sources.map(async([path,key,running])=>{
    try {
      const response=await fetchImpl(base+path,{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(response.status===404)return{path,known:true,busy:0,supported:false};
      if(!response.ok)return{path,known:false,busy:null};
      const body=await response.json();if(!Array.isArray(body[key]))return{path,known:false,busy:null};
      return{path,known:true,busy:body[key].filter(running).length,supported:true};
    }catch{return{path,known:false,busy:null};}
  }));
  try {
    const response=await fetchImpl(base+'/local/orchestration/state',{cache:'no-store',signal:AbortSignal.timeout(5000)});
    if(response.status===404)results.push({path:'orchestration',known:true,busy:0,supported:false});
    else if(!response.ok)results.push({path:'orchestration',known:false,busy:null});
    else {const body=await response.json();const ids=body.runtime?.activeRunIds;results.push({path:'orchestration',known:Array.isArray(ids),busy:Array.isArray(ids)?ids.length:null,supported:true});}
  }catch{results.push({path:'orchestration',known:false,busy:null});}
  return{known:results.every(r=>r.known)&&results.some(r=>r.supported),busy:results.reduce((n,r)=>n+(r.busy??0),0),sources:results};
}

export function activitySummary(state) {
  const labels = {
    '/local/agents/tasks': 'assistant task',
    '/local/claude/sessions': 'Claude turn',
    '/local/antigravity/sessions': 'Antigravity turn',
    '/local/codexchat/sessions': 'Codex turn',
    '/local/together/sessions': 'Together turn',
    '/local/ollama/sessions': 'Local AI turn',
    '/local/rooms/active': 'people-room agent turn',
    '/local/status': 'Desktop terminal',
    orchestration: 'orchestration run',
  };
  const sources = state.sources ?? [];
  const unknown = sources.filter(source => !source.known);
  if (!state.known) return 'activity could not be verified' + (unknown.length ? ': ' + unknown.map(source => labels[source.path] ?? source.path).join(', ') : '');
  const active = sources.filter(source => source.busy > 0);
  if (state.busy > 0) {
    const detail = active.map(source => `${source.busy} ${labels[source.path] ?? source.path}${source.busy === 1 ? '' : 's'}`).join(', ') || `${state.busy} active work item(s)`;
    return 'waiting for ' + detail + (active.some(source => source.path === '/local/status') ? '; close Desktop terminals after their commands finish to allow the update' : '');
  }
  return 'all assistants and Desktop terminals are idle';
}

export async function waitForIdle({
  activity,
  idleMs = 2000,
  maxMs = 45 * 60000,
  pollMs = 1000,
  now = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = console.log,
}) {
  const started = now();
  let idleSince = null, lastMessage = '';
  for(;;){
    const state = await activity();
    const message = activitySummary(state);
    if (message !== lastMessage) {
      log('safe-reload: ' + message + '.');
      lastMessage = message;
    }
    if (state.known && state.busy === 0) {
      idleSince ??= now();
      if (now() - idleSince >= idleMs) return true;
    } else idleSince = null;
    if (now() - started >= maxMs) {
      log('safe-reload: timed out; service was left untouched (' + message + ').');
      return false;
    }
    await pause(pollMs);
  }
}

async function main() {
  const base=process.env.DESKTOP_URL??'http://127.0.0.1:3000';
  const maxMin=Number(process.argv.find(a=>a.startsWith('--max='))?.slice(6)??45);
  if(!Number.isFinite(maxMin)||maxMin<=0||maxMin>1440)throw Error('Use --max=1 through --max=1440 minutes.');
  if (!await waitForIdle({ activity: () => assistantActivity(base), maxMs: maxMin * 60000 })) {
    process.exitCode = 2;
    await noteReload(base, false, 'timed out waiting for idle');
    return;
  }
  await new Promise((resolve,reject)=>execFile('systemctl',['--user','restart','bossmans-desktop-local'],e=>e?reject(e):resolve()));
  console.log('safe-reload: restarted after all known assistant processes were idle.');
  await noteReload(base, true, 'restarted when idle', { tries: 20 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error('safe-reload: '+e.message);process.exitCode=1;});
