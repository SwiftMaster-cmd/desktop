import definitions from './immich-operations.json' with {type:'json'};
import {AppError} from './item.mjs';
export const photoOperations=Object.fromEntries(definitions.map(d=>[d.id,d]));
const fail=m=>{throw new AppError(400,m);};
export function validateOperationValue(value,schema){
 if(schema.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(schema.properties,k))||schema.required?.some(k=>value[k]===undefined))fail('Use the published photo operation contract.');
  for(const [k,v] of Object.entries(value))validateOperationValue(v,schema.properties[k]);
 }else if(schema.type==='string'){
  if(typeof value!=='string'||schema.minLength!==undefined&&value.trim().length<schema.minLength||schema.maxLength!==undefined&&value.length>schema.maxLength||schema.format==='uuid'&&!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value)||schema.format==='date-time'&&(!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)||!Number.isFinite(Date.parse(value)))||schema.pattern&&!new RegExp(schema.pattern).test(value))fail('Invalid bounded photo operation text, identity or source version.');
 }else if(schema.type==='integer'){if(!Number.isInteger(value)||value<schema.minimum||value>schema.maximum)fail('Use a bounded photo page.');}
 else if(schema.type==='boolean'&&typeof value!=='boolean')fail('Use a boolean photo value.');
}
export function validatePhotoOperation(operation,input){
 const definition=Object.hasOwn(photoOperations,operation)?photoOperations[operation]:null;if(!definition)fail('Choose an installed photo operation.');validateOperationValue(input,definition.inputSchema);
 if(input.changes&&!Object.keys(input.changes).length)fail('Supply at least one supported change.');return definition;
}
export function expirePhotoOperations(p,now){
 p.photoOperations??={};
 for(const row of Object.values(p.photoOperations)){
  if(row.status==='pending'&&Date.parse(row.expiresAt)<=Date.parse(now)){row.status='expired';row.notice='The operation expired before acknowledgement. Inspect the laptop receipt before retrying a write with a new identity.';}
  if(row.completedAt&&Date.parse(now)-Date.parse(row.completedAt)>86400000){delete row.output;row.outputExpired=true;}
 }
}
export function queuePhotoOperation(p,id,operation,input,now){
 const d=validatePhotoOperation(operation,input);expirePhotoOperations(p,now);if(!p.hub)throw new AppError(409,'Start and link the laptop hub first.');
 if(Object.values(p.photoOperations).filter(r=>r.status==='pending').length>=4)throw new AppError(429,'Four photo operations are pending. Wait for the laptop.');
 const completed=Object.values(p.photoOperations).filter(r=>r.status!=='pending');while(Object.keys(p.photoOperations).length>=32){delete p.photoOperations[completed.shift().operationId];}
 p.photoOperations[id]={operationId:id,operation,input:structuredClone(input),write:d.write,status:'pending',requestedAt:now,expiresAt:new Date(Date.parse(now)+300000).toISOString()};
 return {operationId:id,status:'pending',notice:d.write?'Queued for the laptop. Inspect the receipt; an interrupted write is never automatically repeated.':'Queued for the laptop. Pending or unavailable never means empty data.'};
}
const object=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const uuid={type:'string',format:'uuid'},date={type:'string',format:'date-time'},text=max=>({type:'string',maxLength:max});
function fields(v,properties,required=Object.keys(properties)){validateOperationValue(v,{type:'object',properties,required});}
const tag=t=>fields(t,{id:uuid,name:text(100),version:date,reference:text(100)});
const album=a=>fields(a,{id:uuid,name:text(160),description:text(2000),descriptionTruncated:{type:'boolean'},assetCount:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},version:date,reference:text(100),url:text(240)},['id','name','description','assetCount','version','reference','url']);
export function validatePhotoOutput(operation,output){
 if(operation==='list_albums'||operation==='list_tags'){
  const key=operation==='list_albums'?'albums':'tags';if(!object(output,[key,'nextOffset','returned'])||!Array.isArray(output[key])||output[key].length>20||output.returned!==output[key].length||output.nextOffset!==null&&(!Number.isInteger(output.nextOffset)||output.nextOffset<0||output.nextOffset>100000))fail('Use bounded album or tag results.');for(const row of output[key])(key==='albums'?album:tag)(row);
 }else if(['get_album','create_album','update_album'].includes(operation)){if(!object(output,['album'])||!output.album)fail('Supply the resulting album.');album(output.album);}
 else if(['get_asset','update_asset'].includes(operation)){
  if(!object(output,['asset'])||!output.asset||!Array.isArray(output.asset.tags)||output.asset.tags.length>50)fail('Supply bounded photo details.');
  const {tags,...a}=output.asset;fields(a,{id:uuid,fileName:text(240),type:text(5),takenAt:date,version:date,favorite:{type:'boolean'},description:text(2000),descriptionTruncated:{type:'boolean'},reference:text(100),url:text(240)},['id','fileName','type','takenAt','version','favorite','description','reference','url']);if(!['IMAGE','VIDEO'].includes(a.type))fail('Invalid media type.');for(const t of tags)tag(t);
 }else if(operation==='create_tag'){if(!object(output,['tag'])||!output.tag)fail('Supply the created tag.');tag(output.tag);}
 else fields(output,{assetId:uuid,targetId:uuid,relationship:{type:'string',maxLength:20},present:{type:'boolean'},reference:text(100)});
 // Links and references come from fixed server-owned formats, never arbitrary provider URLs.
 const rows=output.albums??output.tags??[output.album??output.asset??output.tag].filter(Boolean);
 for(const row of rows){const kind=output.albums||output.album?'album':output.tags||output.tag?'tag':'asset';if(row.reference!==`immich-${kind}:${row.id}`||row.url!==undefined&&row.url!==`https://pop-os.tail9425a0.ts.net/${kind==='album'?'albums':'photos'}/${row.id}`)fail('Use canonical Immich source references.');}
 return output;
}
export function acceptPhotoOperationResults(p,rows,now){
 if(!Array.isArray(rows)||rows.length>2)fail('Use at most two photo operation receipts.');expirePhotoOperations(p,now);
 for(const row of rows){
  if(!object(row,['operationId','status','output'])||!['succeeded','conflict','permission-required','authorization-required','unavailable','uncertain'].includes(row.status))fail('Use a supported photo operation outcome.');
  const task=p.photoOperations[row.operationId];if(!task)fail('Receipt must reference an account-owned photo operation.');if(task.status!=='pending'&&!(task.status==='expired'&&task.write))continue;
  if(row.status==='succeeded')validatePhotoOutput(task.operation,row.output);else if(row.output!==undefined)fail('Failed photo operations do not contain successful results.');
  if(task.write&&row.status==='succeeded')for(const search of Object.values(p.photoSearches??{}))if(search.status==='succeeded')search.invalidatedAt=now;
  task.status=row.status;task.completedAt=now;if(row.output)task.output=structuredClone(row.output);
  task.notice=row.status==='succeeded'?'The laptop completed this operation against Immich. Source records remain authoritative there.':row.status==='uncertain'?'The provider write outcome is uncertain. It will not be automatically repeated. Inspect Immich and the laptop receipt before requesting another write.':row.status==='conflict'?'The source changed or the requested relationship could not be verified. Reload the source before editing.':row.status==='permission-required'?'The saved key lacks permissions for this operation. Inspect Photos capabilities in the laptop panel.':'Immich could not complete this operation. No successful result is claimed.';
 }
}
export function photoOperationResult(p,id,now=new Date().toISOString()){expirePhotoOperations(p,now);const row=p.photoOperations[id];if(!row)throw new AppError(404,'Photo operation not retained. Inspect current source data before creating another write.');return structuredClone(row);}
export function photoCapabilityStatus(source){
 return definitions.map(d=>({...d,available:source?.status==='available'&&source.capabilities?.[d.id]===true}));
}
