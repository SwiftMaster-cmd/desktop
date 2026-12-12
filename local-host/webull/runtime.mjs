import { readFile, mkdir, lstat, readdir, writeFile, rename, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { WebullClient } from './client.mjs';
import { createWebullEngine, quoteValue } from './engine.mjs';
import { collectWebullReport, renderWebullReportHtml, webullReportCsv } from './reports.mjs';
import { validateRules } from '../alpaca/engine.mjs';
import { validateAutomation } from '../alpaca/automation.mjs';
import { AlpacaClient } from '../alpaca/client.mjs';

export const defaultRules = mode => ({approved:false,mode,allowedSymbols:['VTI','VOO'],core:'VTI',buy:{maxOrderUSD:50,maxDayUSD:50,maxWeekUSD:100,minOrderUSD:1},sell:{allowed:false},marketHoursOnly:true,noMargin:true,noShorting:true,noOptions:true});
const readJson = async file => JSON.parse(await readFile(file,'utf8'));
const envValues = text => Object.fromEntries(text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#')&&line.includes('=')).map(line=>{const at=line.indexOf('=');return[line.slice(0,at),line.slice(at+1).replace(/^(["'])(.*)\1$/,'$2')];}));
const keyFile = (home,mode) => join(home,'Vault',`webull-${mode}.json`);
export async function privateWrite(file,value){
  const directory=dirname(file);await mkdir(directory,{recursive:true,mode:0o700});
  const dir=await lstat(directory);if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('Private storage directory is redirected.');
  const tmp=file+'.'+randomUUID()+'.tmp';await writeFile(tmp,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});await rename(tmp,file);
}
async function credentials(home,mode){
  if(!['live','paper'].includes(mode))throw Error('Webull mode must be live or paper.');
  let handle;
  try{handle=await open(keyFile(home,mode),constants.O_RDONLY|constants.O_NOFOLLOW);}catch(e){if(e.code==='ENOENT')return null;throw Error('Webull private credentials could not be read safely.');}
  try{
    const info=await handle.stat();
    if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077))throw Error('Webull credentials must be a private owner-only file.');
    if(info.size>16384)throw Error('Webull private credentials are invalid.');
    let c;try{c=JSON.parse(await handle.readFile('utf8'));}catch{throw Error('Webull private credentials are invalid.');}
    if(!c||c.mode!==mode||!Number.isInteger(c.version)||c.version<1||typeof c.appKey!=='string'||!c.appKey.trim()||typeof c.appSecret!=='string'||!c.appSecret.trim()||/[\r\n\0]/.test(c.appKey+c.appSecret)||c.accountId!=null&&(typeof c.accountId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(c.accountId))||c.accessToken!==undefined&&(typeof c.accessToken!=='string'||!/^[a-fA-F0-9]{32}$/.test(c.accessToken)))throw Error('Webull private credentials are invalid.');
    return c;
  }finally{await handle.close();}
}
async function withSetupLock(home,mode,callback){
  // Read-only broker reports also use this lease to verify the selected account
  // before saving. Keep the lease in state storage so their hardened service
  // never needs write access to the credential directory.
  const directory=join(home,'.local/state/webull-bot');await mkdir(directory,{recursive:true,mode:0o700});
  const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid())throw Error('Private setup storage is redirected.');
  const handle=await open(join(directory,'credential-setup.lock'),constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try{
    const lockInfo=await handle.stat();if(!lockInfo.isFile()||lockInfo.uid!==process.getuid()||(lockInfo.mode&0o077))throw Error('Private setup lock is not owner-only.');
    await new Promise((resolve,reject)=>{const child=spawn('/usr/bin/flock',['--exclusive','--wait','15','3'],{stdio:['ignore','ignore','ignore',handle.fd]});child.once('error',()=>reject(Error('Private setup lock is unavailable.')));child.once('exit',code=>code===0?resolve():reject(Error('Webull setup is busy; reload before saving.')));});
    return await callback();
  }finally{await handle.close();}
}
const sameCredentials=(a,b)=>!!a&&!!b&&a.version===b.version&&a.mode===b.mode&&a.accountId===b.accountId&&a.appKey===b.appKey&&a.appSecret===b.appSecret&&a.accessToken===b.accessToken;
export async function saveWebullCredentials({home=homedir(),mode='live',appKey,appSecret,accountId,expectedVersion}={}){
  if(!['live','paper'].includes(mode)||!Number.isInteger(expectedVersion)||expectedVersion<0||typeof appKey!=='string'||typeof appSecret!=='string'||!appKey.trim()||!appSecret.trim()||appKey.length>512||appSecret.length>2048||/[\r\n\0]/.test(appKey+appSecret)||accountId!=null&&accountId!==''&&(typeof accountId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(accountId)))throw Error('Enter valid Webull application credentials privately.');
  return withSetupLock(home,mode,async()=>{
    const current=await credentials(home,mode),version=current?.version??0;
    if(expectedVersion!==version)throw Error('Webull setup changed; reload before saving.');
    await privateWrite(keyFile(home,mode),{mode,appKey:appKey.trim(),appSecret:appSecret.trim(),accountId:accountId||null,version:version+1});return{ok:true,mode,version:version+1,keysInstalled:true};
  });
}
export async function webullReadiness({home=homedir(),paper=false,botDir=join(home,'.local/share/webull-bot'),stateDir=join(home,'.local/state/webull-bot')}={}){
  const mode=paper?'paper':'live',c=await credentials(home,mode);let r=defaultRules(mode),automation={enabled:false,rules:[]};
  try{r=validateRules(await readJson(join(botDir,paper?'paper-rules.json':'rules.json')));if(r.mode!==mode)throw Error('Webull policy mode mismatch.');}catch(e){if(e.code!=='ENOENT')throw e;}
  try{automation=validateAutomation(await readJson(join(botDir,paper?'paper-automation.json':'automation.json')),mode);}catch(e){if(e.code!=='ENOENT')throw e;}
  let stopped=false;try{await readFile(join(stateDir,...(paper?['paper']:[]),'STOPPED'));stopped=true;}catch(error){if(error.code!=='ENOENT')throw Error('Webull stop-switch state could not be verified.');}
  return{provider:'webull',mode,keysInstalled:!!c,accountSelected:!!c?.accountId,accountEnding:c?.accountId?.slice(-6)??null,version:c?.version??0,tokenInstalled:!!c?.accessToken,tokenStatus:c?.tokenStatus??null,tokenExpiresAt:Number.isSafeInteger(c?.tokenExpiresAt)?new Date(c.tokenExpiresAt).toISOString():null,rulesApproved:r.approved,automationEnabled:automation.enabled,configuredRules:automation.rules.length,automaticSellingAllowed:r.sell.allowed,buyLimits:r.buy,allowedSymbols:r.allowedSymbols,marketClockSource:'Existing Alpaca US market clock',requiresSettledCash:true,stopped};
}
export async function readSavedWebullReport({home=homedir(),paper=false,stateDir=join(home,'.local/state/webull-bot'),now=()=>Date.now()}={}){
  const mode=paper?'paper':'live',c=await credentials(home,mode);if(!c?.accountId)return null;
  const directory=join(stateDir,...(paper?['paper']:[]),'reports');let report,attempt;
  try{report=await readJson(join(directory,'latest.json'));}catch(error){if(error.code==='ENOENT')return null;throw Error('Saved Webull report is invalid.');}
  if(report?.provider!=='webull'||report.mode!==mode||report.accountId!==c.accountId)return null;
  try{attempt=await readJson(join(directory,'last-attempt.json'));}catch(error){if(error.code!=='ENOENT')throw Error('Saved Webull refresh status is invalid.');}
  const generated=Date.parse(report.asOf),at=now(),ageSeconds=Number.isFinite(generated)&&generated<=at+5000?Math.max(0,Math.floor((at-generated)/1000)):null;
  const failedRefresh=!!(attempt?.provider==='webull'&&attempt.mode===mode&&attempt.accountId===c.accountId&&Date.parse(attempt.asOf)>generated&&attempt.errors?.length);
  if(!sameCredentials(c,await credentials(home,mode)))return null;
  return{...report,freshness:{ageSeconds,staleAfterSeconds:36*3600,stale:ageSeconds===null||ageSeconds>36*3600,failedRefresh},...(failedRefresh?{lastAttempt:{asOf:attempt.asOf,coverage:attempt.coverage,errors:attempt.errors}}:{})};
}
export async function createWebullRuntime({home=homedir(),paper=false,botDir=join(home,'.local/share/webull-bot'),stateDir=join(home,'.local/state/webull-bot'),fetchImpl=fetch,now=()=>Date.now(),clientFactory=options=>new WebullClient(options),clockProvider}={}){
  const mode=paper?'paper':'live',selectedState=paper?join(stateDir,'paper'):stateDir;let c=await credentials(home,mode);
  if(!c)throw Error('Webull keys are not installed. Use private setup; never send keys in chat.');
  const makeClient=()=>clientFactory({mode,appKey:c.appKey,appSecret:c.appSecret,accessToken:c.accessToken,fetchImpl,now});let client=makeClient();
  const fresh=async(expected=c)=>{const value=await credentials(home,mode);if(!sameCredentials(value,expected))throw Error('Webull setup changed; reload before continuing.');return value;};
  const updateCredentials=async(expected,patch)=>withSetupLock(home,mode,async()=>{const value=await fresh(expected),next={...value,...patch,version:value.version+1};await privateWrite(keyFile(home,mode),next);c=next;client=makeClient();return c.version;});
  const loadRules=async()=>{await fresh();const r=validateRules(await readJson(join(botDir,paper?'paper-rules.json':'rules.json')));if(r.mode!==mode)throw Error('Webull policy mode mismatch.');return r;};
  const loadAutomation=async()=>validateAutomation(await readJson(join(botDir,paper?'paper-automation.json':'automation.json')),mode);
  const clock=clockProvider??(async()=>{const env=envValues(await readFile(join(home,'Vault','alpaca-live.env'),'utf8'));return new AlpacaClient({mode:'live',keyId:env.ALPACA_LIVE_KEY_ID,secretKey:env.ALPACA_LIVE_SECRET,fetchImpl}).clock();});
  const configured=()=>{if(!c.accountId)throw Error('Select the Webull account privately before reading balances or trading.');return c.accountId;};
  const engine=async()=>{await fresh();const expected={...c};return createWebullEngine({client,accountId:configured(),loadRules:async()=>{await fresh(expected);return loadRules();},stateDir:selectedState,clock,now});};
  const status=async()=>({...await webullReadiness({home,paper,botDir,stateDir}),...await (await engine()).localStatus(),...{enabled:(await loadAutomation()).enabled}});
  const tokenResult=result=>{
    if(!result||typeof result.token!=='string'||!/^[a-fA-F0-9]{32}$/.test(result.token)||!['PENDING','NORMAL','INVALID','EXPIRED'].includes(result.status)||!Number.isSafeInteger(result.expires_at)||result.expires_at<0||result.expires_at>8640000000000000)throw Error('Webull returned invalid authentication metadata.');
    return{accessToken:result.token,tokenStatus:result.status,tokenExpiresAt:result.expires_at};
  };
  return{mode,get client(){return client;},get accountId(){return c.accountId;},stateDir:selectedState,loadRules,loadAutomation,engine,
    async status(){const local=await status();const [accounts,balance,positions]=await Promise.all([client.accounts(),client.balance(configured()),client.positions(configured())]);await fresh();return{...local,accounts,balance,positions,checkedAt:new Date(now()).toISOString()};},
    async connect(){await fresh();const accounts=await client.accounts();await fresh();if(!Array.isArray(accounts)||!accounts.length||accounts.some(a=>typeof a?.account_id!=='string'))throw Error('Webull returned no authorized accounts.');return{ok:true,mode,version:c.version,accounts:accounts.map(a=>({accountId:a.account_id,type:a.account_type,class:a.account_class,selected:a.account_id===c.accountId}))};},
    async selectAccount(accountId,expectedVersion){await fresh();if(!Number.isInteger(expectedVersion)||expectedVersion!==c.version||typeof accountId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(accountId))throw Error('Setup changed or account selection is invalid; reload before selecting.');const expected={...c},accounts=await client.accounts();if(!Array.isArray(accounts)||accounts.filter(a=>a.account_id===accountId).length!==1)throw Error('Account is not authorized by these keys.');const version=await updateCredentials(expected,{accountId});return{ok:true,version};},
    async authenticate(){await fresh();const expected={...c},metadata=tokenResult(await client.createToken());if(!['PENDING','NORMAL'].includes(metadata.tokenStatus)||metadata.tokenExpiresAt<=now())throw Error('Webull authentication token is not active or awaiting verification.');const version=await updateCredentials(expected,metadata);return{ok:true,verificationRequired:metadata.tokenStatus==='PENDING',status:metadata.tokenStatus,expiresAt:new Date(metadata.tokenExpiresAt).toISOString(),version};},
    async checkToken(){await fresh();if(!c.accessToken)return{ok:false,status:'MISSING'};const expected={...c},metadata=tokenResult(await client.checkToken(c.accessToken));if(metadata.accessToken!==c.accessToken)throw Error('Webull returned a mismatched authentication token.');const version=await updateCredentials(expected,metadata);return{ok:metadata.tokenStatus==='NORMAL'&&metadata.tokenExpiresAt>now(),status:metadata.tokenStatus,expiresAt:new Date(metadata.tokenExpiresAt).toISOString(),version};},
    async submit(input){return(await engine()).submit(input);},
    async reconcile(){return(await engine()).reconcile();},
    async automation({dryRun=true}={}){const cfg=await loadAutomation(),r=await loadRules();if(!cfg.enabled||!r.approved)return{ok:true,mode,dryRun,state:'disabled',decisions:[]};const e=await engine(),decisions=[];
      for(const rule of cfg.rules){const profiles=await client.instruments([rule.symbol]),asset=profiles?.data?.find(item=>item.symbol===rule.symbol),category=asset?.sub_category==='ETF'?'US_ETF':'US_STOCK';const quote=quoteValue(await client.quote(rule.symbol,category),rule.symbol,now());if(!quote){decisions.push({id:rule.id,state:'unavailable-quote'});continue;}const price=rule.side==='buy'?quote.ask:quote.bid,trigger=rule.when==='at-or-below'?price<=rule.price:price>=rule.price;if(!trigger){decisions.push({id:rule.id,state:'not-triggered'});continue;}
        const identity=value=>JSON.stringify([value.id,value.symbol,value.side,value.when,value.price,value.usd??null,value.qty??null]);const beforeSubmit=async({quote:currentQuote}={})=>{await fresh();const current=await loadAutomation(),candidate=current.rules.find(value=>value.id===rule.id);const currentPrice=rule.side==='buy'?currentQuote?.ask:currentQuote?.bid;const stillTriggered=Number.isFinite(currentPrice)&&(rule.when==='at-or-below'?currentPrice<=rule.price:currentPrice>=rule.price);return current.enabled&&current.version===cfg.version&&candidate&&identity(candidate)===identity(rule)&&stillTriggered;};
        const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now()));
        decisions.push({id:rule.id,...await e.submit({side:rule.side,symbol:rule.symbol,usd:rule.usd,qty:rule.qty,requestId:`auto-${cfg.version}-${rule.id}-${day}`,owner:false,dryRun,beforeSubmit})});}
      return{ok:decisions.every(d=>d.ok!==false),mode,dryRun,decisions};},
    async report({days=30,save=false}={}){let snapshots=[];const directory=join(selectedState,'reports');
      try{for(const name of(await readdir(join(directory,'history'))).sort().slice(-500)){if(!name.endsWith('.json'))continue;const old=await readJson(join(directory,'history',name));if(old.provider==='webull')snapshots.push({provider:'webull',mode:old.mode,accountId:old.accountId,asOf:old.asOf,equity:old.coverage?.account?old.account?.equity:null,cash:old.coverage?.account?old.account?.cash:null});}}catch(e){if(e.code!=='ENOENT')throw e;}
      const report=await collectWebullReport({client,accountId:configured(),mode,now,days,automation:await status(),snapshots});
      await fresh();
      if(save){await withSetupLock(home,mode,async()=>{await fresh();let existing=null;try{existing=await readJson(join(directory,'latest.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
        let lastAttempt=null;try{lastAttempt=await readJson(join(directory,'last-attempt.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
        if(lastAttempt?.accountId!==c.accountId||lastAttempt?.mode!==mode||!Number.isFinite(Date.parse(lastAttempt?.asOf))||Date.parse(lastAttempt.asOf)<=Date.parse(report.asOf))await privateWrite(join(directory,'last-attempt.json'),report);
        await privateWrite(join(directory,'history',report.asOf.replace(/[:.]/g,'-')+'-'+createHash('sha256').update(c.accountId).digest('hex').slice(0,12)+'.json'),report);
        const sameAccount=existing?.provider==='webull'&&existing.mode===mode&&existing.accountId===c.accountId;
        const newer=!sameAccount||!Number.isFinite(Date.parse(existing.asOf))||Date.parse(report.asOf)>=Date.parse(existing.asOf);
        if(newer&&report.coverage.account&&(!report.errors.length||!sameAccount)){await privateWrite(join(directory,'latest.json'),report);await privateWrite(join(directory,'latest.html'),renderWebullReportHtml(report));await privateWrite(join(directory,'latest.csv'),webullReportCsv(report));}
      });}
      return report;},
  };
}
