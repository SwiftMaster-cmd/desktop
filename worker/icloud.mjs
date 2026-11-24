import {createDAVClient} from 'tsdav';
import {firebaseConfig} from '../firebase.config.mjs';
import {AppError} from '../src/item.mjs';
import {parseVcard} from '../src/people.mjs';
import {parseCalendarData} from '../src/icloud-events.mjs';
import {sourceInfo,changeSource,newSource} from '../src/icloud-write.mjs';
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
export function allowedAppleUrl(value){const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&(!url.port||url.port==='443')&&(url.hostname==='caldav.icloud.com'||url.hostname==='contacts.icloud.com'||/^p\d+-(caldav|contacts|carddav)\.icloud\.com$/.test(url.hostname));}
export function appleTransport({writeTarget=null}={}){let count=0,total=0;const deadline=Date.now()+45000;
 return async function safeFetch(input,options={}){
  let url=String(input);
  const method=options.method??'GET';const writing=['PUT','DELETE'].includes(method);
  if(writing){if(!writeTarget||new URL(url).href!==new URL(writeTarget).href)throw new AppError(403,'Invalid write target.');}
  else if(!['GET','PROPFIND','REPORT','OPTIONS'].includes(method))throw new AppError(405,'Method not allowed.');
  for(let redirect=0;redirect<4;redirect++){
   if(!allowedAppleUrl(url)||++count>48||Date.now()>deadline)throw new Error('iCloud request limit.');
   const response=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(Math.max(1,Math.min(15000,deadline-Date.now())))});
   if(response.status===412)throw new AppError(409,'This record changed in iCloud. Refresh before saving again.');
   if(response.status===404)throw new AppError(409,'This iCloud record no longer exists. Refresh to update the list.');
   if(writing&&[301,302,303,307,308].includes(response.status))throw new AppError(503,'The write target moved. Refresh before retrying; no write was replayed.');
   if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();url=new URL(response.headers.get('location'),url).href;continue;}
   if(response.status===401||response.status===403)throw new AppError(422,'iCloud denied access. Check your app-specific password and the calendar or address book permissions.');
   if(!response.ok&&response.status!==207)throw new Error('iCloud unavailable.');
   const chunks=[];let size=0;const reader=response.body?.getReader();
   if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;total+=value.length;if(total>8_000_000){await reader.cancel();throw new Error('iCloud response limit.');}chunks.push(value);}
   const body=new Uint8Array(size);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
   const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('content-length');return new Response([204,205,304].includes(response.status)?null:body,{status:response.status,headers});
  }
  throw new Error('Too many redirects.');
 };
}
async function key(secret){if(!/^[a-f0-9]{64}$/.test(secret??''))throw new AppError(503,'iCloud credential storage is not configured.');return crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),v=>parseInt(v,16)),{name:'AES-GCM'},false,['encrypt','decrypt']);}
export async function seal(value,secret){const iv=crypto.getRandomValues(new Uint8Array(12));const data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(secret),new TextEncoder().encode(JSON.stringify(value))));return {iv:Array.from(iv),data:Array.from(data)};}
export async function unseal(value,secret){return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(value.iv)},await key(secret),new Uint8Array(value.data))));}
async function identify(request){
 if(!request.headers.get('oai-authenticated-user-id'))throw new AppError(401,'Sign in to the website first.');
 const idToken=request.headers.get('Authorization')?.replace(/^Bearer /,'');if(!idToken)throw new AppError(401,'Sign in to Firebase first.');
 let claims;try{claims=JSON.parse(atob(idToken.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));}catch{throw new AppError(401,'Sign in to Firebase again.');}
 if(claims.aud!==firebaseConfig.projectId||claims.iss!==`https://securetoken.google.com/${firebaseConfig.projectId}`)throw new AppError(401,'Use this desktop’s Firebase account.');
 const response=await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken}),signal:AbortSignal.timeout(10000)});
 const user=(await response.json()).users?.[0];if(!response.ok||!user?.localId)throw new AppError(401,'Sign in to Firebase again.');
 return 'icloud-connections/'+hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(request.headers.get('oai-authenticated-user-id')+':'+user.localId))))+'.json';
}
async function clients(credentials){const transport=appleTransport();const calendar=await createDAVClient({serverUrl:'https://caldav.icloud.com',credentials,authMethod:'Basic',defaultAccountType:'caldav',fetch:transport});const contacts=await createDAVClient({serverUrl:'https://contacts.icloud.com',credentials,authMethod:'Basic',defaultAccountType:'carddav',fetch:transport});return {calendar,contacts};}
export async function handleICloud(request,env){try{
 if(!['GET','POST','DELETE'].includes(request.method))throw new AppError(405,'Method not allowed.');
 if(request.method!=='GET'&&request.headers.get('origin')!==new URL(request.url).origin)throw new AppError(403,'Cross-site request rejected.');
 const path=new URL(request.url).pathname;if(!['/api/icloud','/api/icloud/refresh','/api/icloud/edit-info','/api/icloud/mutate'].includes(path))throw new AppError(404,'Not found.');
 const storageKey=await identify(request);
 if(request.method==='DELETE'&&path==='/api/icloud'){await env.BUCKET.delete(storageKey);return json({connected:false});}
 if(request.method==='GET'&&path==='/api/icloud'){
  const object=await env.BUCKET.get(storageKey);if(!object)return json({connected:false});const stored=await object.json();return json({connected:true,verifiedAt:stored.verifiedAt,mode:'read-write',calendarCount:stored.calendarCount,addressBookCount:stored.addressBookCount});
 }
 if(request.method!=='POST')throw new AppError(405,'Method not allowed.');
 let credentials,stored;
 if(path==='/api/icloud'){
  const raw=await request.text();if(raw.length>2048)throw new AppError(413,'Request too large.');let body;try{body=JSON.parse(raw);}catch{throw new AppError(400,'Invalid connection request.');}
  if(typeof body.username!=='string'||!body.username.includes('@')||body.username.length>254||typeof body.password!=='string'||!/^\w{4}(-\w{4}){3}$/.test(body.password))throw new AppError(400,'Enter your Apple Account email and a 16-character app-specific password with hyphens.');
  credentials={username:body.username.trim(),password:body.password};
 }else{
  const object=await env.BUCKET.get(storageKey);if(!object)throw new AppError(409,'Connect iCloud first.');stored=await object.json();credentials=await unseal(stored.credentials,env.ICLOUD_ENCRYPTION_KEY);
 }
 const hash=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))));
 const resourcePrefix=stored?'icloud-dav/'+await hash(storageKey)+'/'+await hash(JSON.stringify(stored.credentials))+'/':null;
 if(path==='/api/icloud/edit-info'||path==='/api/icloud/mutate')return await handleDavOperation(request,env,{credentials,prefix:resourcePrefix,hash},path);
 const resourceMap={};
 const reference=async resource=>{if(!resource.url||!allowedAppleUrl(resource.url))return null;const ref=await hash(resource.type+'|'+resource.url);resourceMap[ref]=resource;return ref;};
 const {calendar,contacts}=await clients(credentials);
 const calendars=await calendar.fetchCalendars(),books=await contacts.fetchAddressBooks();
 const verifiedAt=new Date().toISOString();
 if(path==='/api/icloud'){
  await env.BUCKET.put(storageKey,JSON.stringify({credentials:await seal(credentials,env.ICLOUD_ENCRYPTION_KEY),verifiedAt,calendarCount:calendars.length,addressBookCount:books.length}));
  return json({connected:true,verifiedAt,mode:'read-write',calendarCount:calendars.length,addressBookCount:books.length});
 }
 const events=[],people=[],calendarTargets=[],addressBookTargets=[];
 for(const c of calendars.slice(0,8)){const ref=await reference({type:'calendar',url:c.url});if(ref)calendarTargets.push({ref,name:String(c.displayName??'Calendar')});}
 for(const book of books.slice(0,3)){const ref=await reference({type:'addressbook',url:book.url});if(ref)addressBookTargets.push({ref,name:String(book.displayName??'Contacts')});}const start=new Date(),end=new Date(Date.now()+90*86400000);
 for(const c of calendars.slice(0,8)){
  const objects=await calendar.fetchCalendarObjects({calendar:c,timeRange:{start:start.toISOString(),end:end.toISOString()},expand:true});
  for(const object of objects.slice(0,200)){const ref=await reference({type:'event',url:object.url});events.push(...parseCalendarData(object.data,c.displayName).map(event=>({...event,ref})));}
  if(events.length>=500)break;
 }
 for(const book of books.slice(0,3)){
  const cards=await contacts.fetchVCards({addressBook:book});for(const card of cards.slice(0,500))if(card.data){const ref=await reference({type:'contact',url:card.url});people.push(...parseVcard(card.data).map(person=>({...person,ref})));}if(people.length>=500)break;
 }
 await env.BUCKET.put(resourcePrefix+'resources.json',JSON.stringify(resourceMap));
 return json({connected:true,checkedAt:verifiedAt,mode:'read-write',calendarTargets,addressBookTargets,rangeEnd:end.toISOString(),events:events.slice(0,500),contacts:people.slice(0,500),limited:calendars.length>8||books.length>3||events.length>500||people.length>500});
 }catch(error){return json({error:error instanceof AppError?error.message:'Could not read iCloud. Check your app-specific password and try again.'},error instanceof AppError?error.status:502);}}

async function readBody(request){const raw=await request.text();if(raw.length>20000)throw new AppError(413,'Request too large.');try{const body=JSON.parse(raw);if(!body||typeof body!=='object'||Array.isArray(body))throw new Error();return body;}catch{throw new AppError(400,'Invalid record request.');}}
function authHeader(credentials){return 'Basic '+btoa(String.fromCharCode(...new TextEncoder().encode(credentials.username+':'+credentials.password)));}
export async function handleDavOperation(request,env,{credentials,prefix,hash},path){
 const body=await readBody(request);
 if(typeof body.ref!=='string'||!/^[a-f0-9]{64}$/.test(body.ref))throw new AppError(400,'Choose a record from the current iCloud list.');
 const mapped=await env.BUCKET.get(prefix+'resources.json');const target=mapped?(await mapped.json())[body.ref]:null;if(!target)throw new AppError(409,'Reload iCloud before editing this record.');if(!allowedAppleUrl(target.url))throw new AppError(403,'Invalid record source.');
 const headers={Authorization:authHeader(credentials)};
 if(path==='/api/icloud/edit-info'){
  if(!['event','contact'].includes(target.type))throw new AppError(400,'Choose an event or contact.');
  const response=await appleTransport()(target.url,{method:'GET',headers});const etag=response.headers.get('etag');
  const info=sourceInfo(target.type,await response.text(),String(body.uid??''));
  return json({...info,ref:body.ref,uid:String(body.uid??''),etag,canEdit:info.canEdit&&!!etag&&!etag.startsWith('W/'),canDelete:info.canDelete&&!!etag&&!etag.startsWith('W/'),notice:!etag||etag.startsWith('W/')?'This record does not have a safe write version. Manage it in Apple.':info.notice});
 }
 if(!['create','update','delete'].includes(body.operation)||typeof body.requestId!=='string'||!/^[-a-zA-Z0-9_]{20,80}$/.test(body.requestId))throw new AppError(400,'Invalid save request.');
 const fingerprint=await hash(JSON.stringify({ref:body.ref,uid:body.uid,operation:body.operation,changes:body.changes,etag:body.etag}));
 const receiptKey=prefix+'receipts/'+body.requestId+'.json';const previous=await env.BUCKET.get(receiptKey);
 if(previous){const saved=await previous.json();if(saved.fingerprint!==fingerprint)throw new AppError(409,'This save identifier was already used. Reopen the editor.');return json(saved.result);}
 let url=target.url,data,type=target.type;
 if(body.operation==='create'){
  if(!['calendar','addressbook'].includes(type))throw new AppError(400,'Choose a destination calendar or address book.');
  type=type==='calendar'?'event':'contact';const child=new URL(target.url);child.pathname=child.pathname.replace(/\/?$/,'/')+body.requestId+(type==='event'?'.ics':'.vcf');child.search='';child.hash='';url=child.href;
  data=newSource(type,body.requestId,body.changes);headers['If-None-Match']='*';
 }else{
  if(!['event','contact'].includes(type)||typeof body.etag!=='string'||!body.etag||body.etag.length>1024||body.etag.startsWith('W/')||/[\r\n]/.test(body.etag))throw new AppError(400,'Reload the current record version before saving.');
  const response=await appleTransport()(url,{method:'GET',headers});if(response.headers.get('etag')!==body.etag)throw new AppError(409,'This record changed in iCloud. Your draft is preserved. Refresh and review before saving.');
  const source=await response.text(),info=sourceInfo(type,source,String(body.uid??''));if(!info.canEdit)throw new AppError(422,info.notice);
  if(body.operation==='update')data=changeSource(type,source,String(body.uid??''),body.changes);
  headers['If-Match']=body.etag;
 }
 if(data)headers['Content-Type']=type==='event'?'text/calendar; charset=utf-8':'text/vcard; charset=utf-8';
 try{await appleTransport({writeTarget:url})(url,{method:body.operation==='delete'?'DELETE':'PUT',headers,...(data?{body:data}:{})});}
 catch(error){if(error instanceof AppError)throw error;throw new AppError(503,'Could not confirm the iCloud change. Refresh before retrying; no write will be retried automatically.');}
 const result={saved:true,operation:body.operation,requestId:body.requestId};
 try{await env.BUCKET.put(receiptKey,JSON.stringify({fingerprint,result}));}catch{return json({...result,receiptRecorded:false});}return json(result);
}
