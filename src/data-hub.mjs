import {expirePhotoOperations,queuePhotoOperation} from './photo-operations.mjs';
import {expirePhotoSearches,queuePhotoSearch,acceptPhotoReport} from './photo-search.mjs';
import sourceList from './connection-sources.json' with {type:'json'};
import {AppError} from './item.mjs';
import {validateReport} from '../worker/system-report.mjs';
export const hubSources=Object.fromEntries(sourceList.map(s=>[s.id,s]));
export const hubFail=(s,m)=>{throw new AppError(s,m);};
const clone=v=>structuredClone(v);
export const emptyHub=()=>({version:0,updatedAt:0,payload:JSON.stringify({schemaVersion:1,hub:null,sources:{},system:null,refreshRequests:{},operations:{},receipts:[]})});
export function unpackHub(value){
 if(value===null)return emptyHub();
 if(!value||!Number.isSafeInteger(value.version)||value.version<1||typeof value.payload!=='string')hubFail(503,'The connection archive could not be read. Do not treat it as empty.');
 try{const p=JSON.parse(value.payload);if(p.schemaVersion!==1||!p.sources||!p.refreshRequests||!p.operations||!Array.isArray(p.receipts))throw Error();}catch{hubFail(503,'Unsupported connection archive. Preserve it before migration.');}return value;
}
export function hubStatus(root,accountScope,financeAccountScope,uid,{includeSystemReport=false,now=Date.now()}={}){
 const p=JSON.parse(root.payload);expirePhotoSearches(p,new Date(now).toISOString());expirePhotoOperations(p,new Date(now).toISOString());const hub=p.hub,online=!!hub&&now-Date.parse(hub.lastSeenAt)<90000;
 const sources=sourceList.map(def=>{const saved=p.sources[def.id]??{},lastSuccessAt=saved.lastSuccessAt??null;return {...def,...saved,id:def.id,status:saved.status??'not-reported',lastSuccessAt,stale:!lastSuccessAt||now-Date.parse(lastSuccessAt)>def.freshnessSeconds*1000,canonicalReference:def.id==='onepay'?`user-finances/${uid}/onepay`:`user-connections/${uid}/hub#${def.id==='immich'?'photoSearches':'system'}`,refreshRequest:p.refreshRequests[def.id]??null};});
 return {photoOperationReceiptIds:Object.values(p.photoOperations??{}).filter(r=>['pending','expired'].includes(r.status)&&r.write).map(r=>r.operationId),photoOperationRequests:Object.values(p.photoOperations??{}).filter(r=>r.status==='pending').map(r=>({operationId:r.operationId,operation:r.operation,input:r.input,expiresAt:r.expiresAt})),photoSearchRequests:Object.values(p.photoSearches??{}).filter(r=>r.status==='pending').map(r=>({searchId:r.searchId,query:r.query,expiresAt:r.expiresAt})),schemaVersion:1,accountScope,financeAccountScope,version:root.version,hub:hub?{...hub,online,state:online?hub.runtimeState:'offline',localUrl:'http://127.0.0.1:'+hub.localPort}:null,sources,receipts:p.receipts.slice(-12).reverse(),firebaseReference:`user-connections/${uid}/hub`,...(includeSystemReport?{systemReport:p.system??{latest:null,history:[]}}:{}),notice:'The laptop hosts source adapters and local APIs; private Firebase reports are the cross-device data path. Source authorization and freshness are separate from hub availability. Local controls open only on the Linux laptop.'};
}
export function onepayHubObservation(status,now){
 const sources=Object.values(status.sources??{}),available=sources.filter(s=>s.status==='available').length,lastSuccessAt=sources.map(s=>s.lastSuccessAt).filter(Boolean).sort().at(-1)??null;
 const reauthorize=sources.some(s=>s.failureReason==='reauthorize');
 return {status:status.enabled===false?'paused':reauthorize?'reauthorization-required':available===sources.length&&sources.length?'available':available?'partial':'unavailable',lastAttemptAt:status.lastSyncAt??null,lastSuccessAt,observedAt:now,financeVersion:status.version,financeRefreshRequestedAt:status.refreshRequestedAt??null,availableSources:available,totalSources:sources.length,notice:status.enabled===false?'OnePay sync is paused in Finances.':reauthorize?'Reconnect OnePay privately from the laptop control panel.':available?'Saved financial data remains at its existing Firebase location.':'No successful OnePay source read is available. Do not assume the account is empty.'};
}
export function applyHub(root,name,args,{now=new Date().toISOString(),hash,onepayObservation}={}){
 const p=JSON.parse(root.payload),prior=p.operations[args.requestId];if(prior){if(prior.hash!==hash)hubFail(409,'This request ID belongs to different connection data.');return {root,result:{...prior.result,replayed:true},changed:false};}
 if(args.expectedVersion!==root.version)hubFail(409,'Connections changed. Read the current version and retry.');
 const next={...root,version:root.version+1,updatedAt:Date.parse(now)};let result={version:next.version};
 expirePhotoSearches(p,now);expirePhotoOperations(p,now);
 if(name==='request_photo_operation'){result={...result,...queuePhotoOperation(p,args.requestId,args.operation,args.input,now)};
 }else if(name==='search_photo_metadata'){result={...result,...queuePhotoSearch(p,args.requestId,args.query,now)};
 }else if(name==='request_connection_source_refresh'){
  if(!Object.hasOwn(hubSources,args.providerId))hubFail(400,'Choose an installed source.');if(!p.hub)hubFail(409,'Start and link the laptop hub first.');
  p.refreshRequests[args.providerId]={requestId:args.requestId,requestedAt:now};result.notice='Refresh requested. The laptop will attempt it when running; this is not a successful source read.';
 }else if(name==='publish_data_hub_report'){
  if(typeof args.hubId!=='string'||!/^[A-Za-z0-9_-]{20,80}$/.test(args.hubId)||!['running','paused'].includes(args.runtimeState)||!Number.isInteger(args.localPort)||args.localPort<1024||args.localPort>65535)hubFail(400,'Use a valid laptop identity, runtime state and loopback port.');
  if(p.hub&&p.hub.id!==args.hubId)hubFail(409,'Another laptop identity owns this hub. Restore the enrolled local configuration; do not silently replace it.');
  if(!Array.isArray(args.reports)||args.reports.length>sourceList.length||new Set(args.reports.map(r=>r?.id)).size!==args.reports.length||!args.acknowledgeRefresh||typeof args.acknowledgeRefresh!=='object'||Array.isArray(args.acknowledgeRefresh))hubFail(400,'Use bounded, unique installed source reports and refresh acknowledgements.');
  if(args.runtimeState==='paused'&&(args.reports.length||Object.keys(args.acknowledgeRefresh).length))hubFail(400,'Paused hubs publish health only.');
  p.hub={id:args.hubId,runtimeState:args.runtimeState,localPort:args.localPort,lastSeenAt:now,hostKind:'Linux laptop'};
  const reported=[];
  for(const row of args.reports){
   if(!row||!Object.hasOwn(hubSources,row.id))hubFail(400,'Unknown source adapter.');reported.push(row.id);
   if(row.id==='onepay'){
    if(Object.keys(row).some(k=>k!=='id'))hubFail(400,'OnePay uses its existing canonical snapshot, never a second financial data copy.');
    if(!onepayObservation)hubFail(503,'OnePay observation is unavailable.');const prior=p.sources.onepay??{};p.sources.onepay={...prior,...clone(onepayObservation),lastSuccessAt:onepayObservation.lastSuccessAt??prior.lastSuccessAt??null};
   }else if(row.id==='immich'){acceptPhotoReport(p,row,now);
   }else{
    if(Object.keys(row).some(k=>!['id','collectedAt','report'].includes(k))||typeof row.collectedAt!=='string'||!Number.isFinite(Date.parse(row.collectedAt))||Date.parse(row.collectedAt)>Date.parse(now)+60000||Date.parse(row.collectedAt)<Date.parse(now)-300000)hubFail(400,'Supply a current, dated system report.');
    const fields=['cpuPercent','memoryUsed','memoryTotal','diskUsed','diskTotal','uptimeSeconds','batteryPercent','charging','powerOnline'];
    if(!row.report||Object.keys(row.report).some(k=>!fields.includes(k)))hubFail(400,'Only aggregate system measurements may be saved.');
    const latest={...validateReport(row.report),receivedAt:now,collectedAt:new Date(row.collectedAt).toISOString(),deviceName:'Linux laptop'};
    const history=[...(p.system?.history??[]),{cpuPercent:latest.cpuPercent,memoryPercent:latest.memoryUsed/latest.memoryTotal*100,receivedAt:now}].slice(-60);
    p.system={latest,history};p.sources.system={status:'available',lastAttemptAt:now,lastSuccessAt:now,observedAt:now,notice:'Aggregate measurements received through the laptop hub and private Firebase.'};
   }
  }
  for(const [id,requestId]of Object.entries(args.acknowledgeRefresh)){
   if(!reported.includes(id)||typeof requestId!=='string')hubFail(400,'Only an attempted source may acknowledge its observed refresh request.');
   if(p.refreshRequests[id]?.requestId===requestId)delete p.refreshRequests[id];
  }
  const receipt={requestId:args.requestId,version:next.version,receivedAt:now,hubId:args.hubId,sources:reported,runtimeState:args.runtimeState};p.receipts.push(receipt);p.receipts=p.receipts.slice(-64);result.receipt=receipt;
 }else hubFail(400,'Unknown connection mutation.');
 p.operations[args.requestId]={hash,result};for(const id of Object.keys(p.operations).slice(0,-256))delete p.operations[id];next.payload=JSON.stringify(p);if(new TextEncoder().encode(next.payload).length>512000)hubFail(413,'Connection archive limit reached; prior data was retained.');return {root:next,result,changed:true};
}
