import {AppError} from './item.mjs';
export const onepaySources = {
 accounts: {tool:'get_user_accounts',title:'Accounts',coverage:'Enrolled accounts returned by OnePay'},
 transactions: {tool:'get_banking_transactions',title:'Recent spending',coverage:'Default spending pocket only; last 30 days, at most 50 transactions; no pagination'},
 credit: {tool:'get_credit_card_summary',title:'Credit card',coverage:'OnePay credit card summary, if enrolled'},
 payLater: {tool:'get_pay_later_summary',title:'Pay Later',coverage:'OnePay Pay Later summary, if enrolled'},
 earnings: {tool:'get_atwork_earnings',title:'Work earnings',coverage:'Current pay period, if enrolled'}
};
export const onepayFailureReasons = {
 reauthorize:'OnePay login could not be refreshed. Reconnect OnePay privately in the Linux Codex client; saved data was retained.',
 'provider-unavailable':'The OnePay service or product could not be read. Saved data was retained.',
 'schema-changed':'OnePay’s read-only tool catalogue changed or is unavailable. Sync stopped before reading; saved data was retained.'
};
export const financeError=(status,message)=>{throw new AppError(status,message);};
export function cleanProviderData(value){
 let nodes=0;
 const visit=(v,depth=0)=>{
  if(++nodes>12000||depth>12)financeError(413,'Provider data exceeds the bounded snapshot.');
  if(v===null||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v))return v;
  if(typeof v==='string'){if(v.length>12000||/\bBearer\s+[A-Za-z0-9._-]{20,}|\b(?:\d[ -]?){13,19}\b/.test(v))financeError(400,'Credential or full financial identifier detected.');return v;}
  if(Array.isArray(v)){if(v.length>500)financeError(413,'Provider array exceeds the bounded snapshot.');return v.map(x=>visit(x,depth+1));}
  if(v&&Object.getPrototypeOf(v)===Object.prototype){const out={};for(const [k,x]of Object.entries(v)){const key=k.replace(/[^a-z0-9]/gi,'').toLowerCase();if(!k||k.length>160||['__proto__','prototype','constructor'].includes(k)||/token|password|secret|credential|authorization|privatekey/.test(key)||/^(cvv|cvc|pin|pan|routingnumber|accountnumber|cardnumber|ssn|socialsecuritynumber)$/.test(key))financeError(400,'Credentials and full financial identifiers cannot be saved.');out[k]=visit(x,depth+1);}return out;}
  financeError(400,'Provider data must be plain JSON.');
 };
 const out=visit(value);if(new TextEncoder().encode(JSON.stringify(out)).length>180000)financeError(413,'Provider snapshot is too large.');return out;
}
export const emptyFinance=()=>({version:0,enabled:true,updatedAt:0,payload:JSON.stringify({sources:{},operations:{},receipts:[],refreshRequestedAt:null})});
export function unpackFinance(root){if(!root)return emptyFinance();if(!Number.isSafeInteger(root.version)||root.version<1||typeof root.enabled!=='boolean'||typeof root.payload!=='string')financeError(503,'Unsupported finance archive. Preserve it before upgrading.');try{const p=JSON.parse(root.payload);if(!p.sources||!p.operations||!Array.isArray(p.receipts))throw Error();return root;}catch{financeError(503,'Finance archive could not be read. Do not treat it as empty.');}}
export function financeStatus(root,accountScope,now=Date.now()){
 const payload=JSON.parse(root.payload),sources=Object.fromEntries(Object.entries(payload.sources).map(([id,s])=>[id,{...onepaySources[id],status:s.status,notice:s.notice,failureReason:s.failureReason??null,checkedAt:s.checkedAt,lastSuccessAt:s.lastSuccessAt??null,digest:s.digest??null,stale:!s.lastSuccessAt||now-Date.parse(s.lastSuccessAt)>1800000}]));
 return {provider:'OnePay',accountScope,version:root.version,enabled:root.enabled,updatedAt:root.updatedAt||null,sources,lastSyncAt:payload.receipts.at(-1)?.finishedAt??null,refreshRequestedAt:payload.refreshRequestedAt,receipts:payload.receipts.slice(-20).reverse(),scope:'Read-only Linux MCP → private Firebase snapshot',notice:'Linux and its sync service must be running. Polls every 15 minutes; The laptop hub checks refresh requests about every 20 seconds while running. Sync time is a retrieval time, not proof of real-time provider updates. Numeric amounts retain provider units unless currency/units are explicitly supplied. Financial data is excluded from Site AI sharing.'};
}
export async function applyFinance(root,name,args,{actor='assistant',now=new Date().toISOString(),hash,hashData}){
 const p=JSON.parse(root.payload),prior=p.operations[args.requestId];
 if(prior){if(prior.hash!==hash)financeError(409,'This requestId belongs to different data.');return {root,result:{...prior.result,replayed:true},changed:false};}
 if(args.expectedVersion!==root.version)financeError(409,'Finance changed. Read its current version before retrying.');

 const next={...root,version:root.version+1,updatedAt:Date.parse(now)};
 let result={version:next.version};
 if(name==='configure_onepay_sync'){
  if(actor!=='user')financeError(403,'Pause and resume are controlled by the owner on the website.');
  if(typeof args.enabled!=='boolean')financeError(400,'Supply enabled as a boolean.');next.enabled=args.enabled;
 }else if(name==='request_onepay_refresh'){
  if(!root.enabled)financeError(409,'OnePay sync is paused. Resume it on the website first.');p.refreshRequestedAt=now;result.notice='Refresh requested. The Linux worker checks for requests every minute.';
 }else if(name==='publish_onepay_snapshot'){
  if(!root.enabled)financeError(403,'OnePay sync is paused. No provider data was saved.');
  if(!Array.isArray(args.sources)||args.sources.length!==5||new Set(args.sources.map(s=>s?.id)).size!==5)financeError(400,'Publish one bounded result for each of the five supported sources.');
  const statuses={};
  for(const input of args.sources){
   if(!input||!Object.hasOwn(onepaySources,input.id)||Object.keys(input).some(k=>!['id','status','data','reason'].includes(k))||!['available','unavailable'].includes(input.status))financeError(400,'Use only supported source IDs, statuses and data.');
   if(input.reason!==undefined&&(input.status!=='unavailable'||!Object.hasOwn(onepayFailureReasons,input.reason)))financeError(400,'Use a supported unavailable-source reason.');
   const old=p.sources[input.id]??{},entry={...old,status:input.status,checkedAt:now};
   if(input.status==='available'){
    if(!input.data||typeof input.data!=='object')financeError(400,'A successful source must contain a JSON object or array.');
    delete entry.failureReason;entry.data=cleanProviderData(input.data);entry.digest=await hashData(entry.data);entry.lastSuccessAt=now;entry.notice='Retrieved from the read-only OnePay tool.';
   }else{if(input.data!==undefined)financeError(400,'Unavailable results must not contain data.');entry.failureReason=input.reason??'provider-unavailable';entry.notice=onepayFailureReasons[entry.failureReason];}
   p.sources[input.id]=entry;statuses[input.id]=entry.status;
  }
  p.receipts.push({requestId:args.requestId,version:next.version,finishedAt:now,statuses});p.receipts=p.receipts.slice(-50);result.sources=statuses;
 }else financeError(400,'Unsupported finance action.');
 p.operations[args.requestId]={hash,result};for(const id of Object.keys(p.operations).slice(0,-512))delete p.operations[id];next.payload=JSON.stringify(p);if(new TextEncoder().encode(next.payload).length>1200000)financeError(413,'Finance archive is full. No previous data was removed.');
 return {root:next,result,changed:true};
}
