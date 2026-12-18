// Completed builds are an atomic handoff to the host. Source edits and partial builds never restart it.
import { readFile, writeFile, rename, readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { assistantActivity, activitySummary } from '../scripts/safe-reload.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const FILES = ['server/index.js','app.mjs','style.css'];
async function walkSource(dir, root = dir) {
  let out = [];
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (d.name === 'node_modules' || d.name.startsWith('.')) continue;
    const p = join(dir, d.name);
    if (d.isDirectory()) out = out.concat(await walkSource(p, root));
    else if (/\.(mjs|js)$/.test(d.name)) out.push([relative(root, p), p]);
  }
  return out;
}
export async function sourceFingerprint(dir, { verifyOutputs = false } = {}) {
  try {
    const files = (await walkSource(dir)).sort((a, b) => a[0].localeCompare(b[0]));
    if (!files.length) return null;
    const parts = await Promise.all(files.map(async ([rel, full]) => {
      const st = await stat(full);
      if (verifyOutputs) {
        const buf = await readFile(full);
        if (!buf.length) throw new Error('empty source file');
        return `${rel}:${st.size}:${digest(buf)}`;
      }
      return `${rel}:${st.size}:${Math.trunc(st.mtimeMs)}`;
    }));
    return digest(parts.join('\n')).slice(0, 24);
  } catch { return null; }
}
export async function publishCompletedBuild(dist) {
  const files = Object.fromEntries(await Promise.all(FILES.map(async file=>[file,digest(await readFile(join(dist,file)))])));
  const marker={schema:1,id:randomUUID(),completedAt:new Date().toISOString(),files};
  await writeFile(join(dist,'build-ready.json.tmp'),JSON.stringify(marker));
  await rename(join(dist,'build-ready.json.tmp'),join(dist,'build-ready.json'));
  return marker;
}
export async function completedBuild(dist, {verifyOutputs=true}={}) {
  try {
    const marker=JSON.parse(await readFile(join(dist,'build-ready.json'),'utf8'));
    if(marker.schema!==1||!/^[a-f0-9-]{36}$/i.test(marker.id??'')||!Number.isFinite(Date.parse(marker.completedAt))||FILES.some(f=>!/^[a-f0-9]{64}$/.test(marker.files?.[f]??'')))return null;
    // A build marker left behind next to changed/partial outputs is not proof of a completed build.
    if(verifyOutputs&&!(await Promise.all(FILES.map(async f=>digest(await readFile(join(dist,f)))===marker.files[f]))).every(Boolean))return null;
    return marker;
  } catch { return null; }
}

export function createAutoRefresh({bootId=null,readBuild,activity,restart,idleMs=2000,now=Date.now,log=()=>{},manual=false}) {
  let pendingId=null,pendingAt=null,idleSince=null,busy=false,applying=false,tickPromise=null,closed=false,restarting=false,lastError=null,lastCheck=null,lastActivity=null;
  const summary=state=>activitySummary(state);
  const status=()=>{
    const pending=Boolean(pendingId),idle=Boolean(lastActivity?.known&&lastActivity.busy===0);
    const checks=pending?[
      {ok:true,label:'Build verified',detail:'Completed build '+pendingId.slice(0,8)+' matches its recorded hashes'},
      {ok:idle,label:idle?'Nothing running':'Work in progress',detail:lastActivity?summary(lastActivity):'not checked yet'},
    ]:[];
    return {automaticRefresh:!manual,mode:manual?'manual':'automatic',bootBuildId:bootId,pendingBuildId:pendingId,pendingSince:pendingAt,lastCheckedAt:lastCheck,
      state:restarting?'restarting':pendingId?(manual?'ready-to-apply':'applying'):'current',
      canApply:pending&&!restarting,safe:pending&&idle,checks,error:lastError};
  };
  async function observe(){
    const build=await readBuild({verifyOutputs:false});if(closed)return null;
    lastCheck=new Date(now()).toISOString();
    if(!build){pendingId=null;pendingAt=null;idleSince=null;return null;}
    if(build.id===bootId){pendingId=null;pendingAt=null;idleSince=null;lastError=null;return null;}
    if(pendingId!==build.id){
      const verified=await readBuild({verifyOutputs:true});if(closed)return null;
      if(verified?.id!==build.id){idleSince=null;return null;}
      pendingId=build.id;pendingAt=build.completedAt??lastCheck;idleSince=null;lastError=null;
      log(manual?'refresh: completed update ready; waiting for a manual restart.':'auto-refresh: completed update detected; restarting.');
    }
    lastActivity=await activity();if(closed)return null;
    return build;
  }
  function tick(){
    if(busy||applying||closed||restarting)return tickPromise??Promise.resolve();
    busy=true;
    const run=(async()=>{
      try{
        const build=await observe();if(!build||manual||applying)return;
        // Each completed update restarts the server. The settle window only folds a burst of writes into one restart.
        idleSince??=now();if(now()-idleSince<idleMs)return;
        const latest=await readBuild({verifyOutputs:true});if(closed||applying)return;
        if(latest?.id!==pendingId){idleSince=null;return;}
        restarting=true;lastError=null;await restart({force:true});
      }catch(e){restarting=false;idleSince=null;lastError=e.message;log('auto-refresh: '+e.message);}
      finally{busy=false;if(tickPromise===run)tickPromise=null;}
    })();
    tickPromise=run;
    return run;
  }
  // Manual push: wait for any in-flight poll instead of rejecting with 409, re-verify the build, refuse when unsafe unless forced.
  async function apply({force=false}={}){
    if(restarting)return{ok:false,code:'restarting',error:'A restart is already in progress.'};
    if(applying)return{ok:false,code:'busy',error:'A restart check is already running. Try again in a moment.'};
    applying=true;
    try{
      if(tickPromise){
        await Promise.race([tickPromise.catch(()=>{}),new Promise(r=>setTimeout(r,force?1500:5000))]);
        if(restarting)return{ok:false,code:'restarting',error:'A restart is already in progress.'};
      }
      let build;
      try{build=await observe();}catch(e){lastError='Could not check the update: '+e.message;return{ok:false,code:'check-failed',error:lastError};}
      if(!build)return{ok:false,code:'nothing-pending',error:'No completed update is waiting.'};
      const latest=await readBuild({verifyOutputs:true});
      if(latest?.id!==pendingId)return{ok:false,code:'build-changed',error:'The build changed while checking. Review the update and try again.'};
      const safe=lastActivity.known&&lastActivity.busy===0;
      if(!safe&&!force)return{ok:false,code:lastActivity.known?'work-active':'unverified',error:'Not restarted: '+summary(lastActivity)+'.',checks:status().checks};
      restarting=true;lastError=null;
      try{await restart({force});}catch(e){restarting=false;lastError=e.message;return{ok:false,code:'restart-refused',error:e.message};}
      return{ok:true,forced:force&&!safe,buildId:pendingId};
    }finally{applying=false;}
  }
  return {tick,status,apply,close(){closed=true;}};
}
export async function startAutoRefresh({dist,watchDir=null,base,restart,bootId,intervalMs=1500,idleMs=200,log=console.log,manual=true}) {
  if(bootId===undefined)bootId=(await completedBuild(dist))?.id??null;
  const bootSource=watchDir?await sourceFingerprint(watchDir,{verifyOutputs:false}):null;
  const effectiveBootId=watchDir?`${bootId??''}|${bootSource??''}`:bootId;
  let lastSource=bootSource,sourceChangedAt=null;
  const readBuild=watchDir?async options=>{
    const [b,s]=await Promise.all([completedBuild(dist,options),sourceFingerprint(watchDir,{verifyOutputs:false})]);
    if(!s||(bootId&&!b))return null;
    if(options?.verifyOutputs&&s!==bootSource){
      const verified=await sourceFingerprint(watchDir,{verifyOutputs:true});
      if(!verified)return null;
    }
    if(s!==lastSource){lastSource=s;sourceChangedAt=new Date().toISOString();}
    const id=`${b?.id??bootId??''}|${s}`;
    const completedAt=(b?.id===bootId&&s!==bootSource&&sourceChangedAt)?sourceChangedAt:(b?.completedAt??new Date().toISOString());
    return {id,completedAt};
  }:options=>completedBuild(dist,options);
  const monitor=createAutoRefresh({bootId:effectiveBootId,idleMs,readBuild,activity:()=>assistantActivity(base),restart,log,manual});
  let timer=null,stopped=false;
  const schedule=()=>{if(stopped)return;timer=setTimeout(async()=>{try{await monitor.tick();}finally{schedule();}},intervalMs);timer.unref?.();};
  schedule();
  return {...monitor,close(){stopped=true;clearTimeout(timer);monitor.close();}};
}
