#!/usr/bin/env node
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWebullRuntime, webullReadiness, privateWrite } from './runtime.mjs';

export async function runCli(args=process.argv.slice(2),{home=homedir(),runtimeFactory=createWebullRuntime}={}) {
  const paper=args.includes('--paper'),mode=paper?'paper':'live',pos=args.filter(x=>!x.startsWith('--')),command=pos[0]??'status';
  const option=name=>args.find(x=>x.startsWith(`--${name}=`))?.slice(name.length+3);
  if(command==='setup')return{ok:true,setup:'http://127.0.0.1:3000/local/webull',mode,keysInChat:false};
  if(command==='stop'){for(const suffix of(paper?['paper']:['','paper']))await privateWrite(join(home,'.local/state/webull-bot',suffix,'STOPPED'),{at:new Date().toISOString()});return{ok:true,stopped:true,modes:paper?['paper']:['live','paper']};}
  const ready=await webullReadiness({home,paper});
  if(command==='status'&&!ready.keysInstalled)return{ok:true,...ready,connection:'waiting-for-private-keys'};
  const runtime=await runtimeFactory({home,paper});
  switch(command){
    case'status':return runtime.status();
    case'connect':return runtime.connect();
    case'orders':{const account=await runtime.connect(),selected=account.accounts.filter(a=>a.selected);if(selected.length!==1)throw Error('Select one authorized account privately.');return runtime.client.openOrders(selected[0].accountId);}
    case'quote':if(!pos[1])throw Error('Choose a symbol.');return runtime.client.quote(pos[1].toUpperCase());
    case'report':return runtime.report({days:Number(option('days')??30),save:true});
    case'automation':return runtime.automation({dryRun:!args.includes('--execute')});
    case'reconcile':return runtime.reconcile();
    case'resume':return(await runtime.engine()).resume();
    case'buy':case'sell':return runtime.submit({side:command,symbol:pos[1],...(command==='buy'?{usd:pos[2]}:{qty:pos[2]}),owner:args.includes('--owner'),requestId:option('request-id'),dryRun:args.includes('--dry')});
    default:throw Error('Supported: status, setup, connect, quote, orders, report, automation, reconcile, stop, resume, buy, sell.');
  }
}
export async function main(){try{const result=await runCli();console.log(JSON.stringify(result,null,2));if(result.ok===false)process.exitCode=3;else if(result.errors?.length)process.exitCode=1;}catch{console.error(JSON.stringify({ok:false,error:'Webull action could not complete. Check private setup, account authorization and saved rules; no automatic order retry was made.'}));process.exitCode=1;}}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
