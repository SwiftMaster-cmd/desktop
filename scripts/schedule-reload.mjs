// Older hosts use the existing safe-reload helper once; updated hosts watch completed builds themselves.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const exec = promisify(execFile);
export async function scheduleReload({root=dirname(dirname(fileURLToPath(import.meta.url))),base=process.env.DESKTOP_URL??'http://127.0.0.1:3000',fetchImpl=fetch,probe=()=>exec('systemctl',['--user','show','bossmans-desktop-local','--property=ActiveState','--value'],{timeout:3000}),spawnProcess=spawn}={}) {
  try{
    const response=await fetchImpl(base+'/local/update-status',{cache:'no-store',signal:AbortSignal.timeout(2000)});
    if(response.ok){const status=await response.json();if(status.automaticRefresh===true)return {state:'host-watching'};if(status.mode==='manual'&&status.automaticRefresh===false)return {state:'manual-update-ready',reason:'completed build retained for the owner update action'};}
  }catch{}
  try{const result=await probe();if(result.stdout?.trim()!=='active')return {state:'pending-host',reason:'local service is not active; completed build retained'};}
  catch{return {state:'pending-host',reason:'user service control is unavailable here; completed build retained'};}
  try{
    const child=spawnProcess(process.execPath,[join(root,'scripts/safe-reload.mjs')],{cwd:root,detached:true,stdio:'ignore',env:{...process.env,DESKTOP_URL:base}});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
    return {state:'scheduled-when-idle'};
  }catch{return {state:'pending-host',reason:'safe reload could not be scheduled; completed build retained'};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(await scheduleReload()));
