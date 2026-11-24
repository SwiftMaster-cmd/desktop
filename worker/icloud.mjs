import {createDAVClient} from 'tsdav';
import {firebaseConfig} from '../firebase.config.mjs';
import {AppError} from '../src/item.mjs';
import {parseVcard} from '../src/people.mjs';
import {parseCalendarData} from '../src/icloud-events.mjs';
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
export function allowedAppleUrl(value){const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&(!url.port||url.port==='443')&&(url.hostname==='caldav.icloud.com'||url.hostname==='contacts.icloud.com'||/^p\d+-(caldav|contacts|carddav)\.icloud\.com$/.test(url.hostname));}
function appleTransport(){let count=0,total=0;const deadline=Date.now()+45000;
 return async function safeFetch(input,options={}){
  let url=String(input);
  if(!['GET','PROPFIND','REPORT','OPTIONS'].includes(options.method??'GET'))throw new Error('Read-only connection.');
  for(let redirect=0;redirect<4;redirect++){
   if(!allowedAppleUrl(url)||++count>48||Date.now()>deadline)throw new Error('iCloud request limit.');
   const response=await fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(Math.max(1,Math.min(15000,deadline-Date.now())))});
   if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();url=new URL(response.headers.get('location'),url).href;continue;}
   if(response.status===401||response.status===403)throw new AppError(422,'iCloud rejected the app-specific password. Check it or generate a new one.');
   if(!response.ok&&response.status!==207)throw new Error('iCloud unavailable.');
   const chunks=[];let size=0;const reader=response.body?.getReader();
   if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;total+=value.length;if(total>8_000_000){await reader.cancel();throw new Error('iCloud response limit.');}chunks.push(value);}
   const body=new Uint8Array(size);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
   const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('content-length');return new Response(body,{status:response.status,headers});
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
 const path=new URL(request.url).pathname;if(!['/api/icloud','/api/icloud/refresh'].includes(path))throw new AppError(404,'Not found.');
 const storageKey=await identify(request);
 if(request.method==='DELETE'&&path==='/api/icloud'){await env.BUCKET.delete(storageKey);return json({connected:false});}
 if(request.method==='GET'&&path==='/api/icloud'){
  const object=await env.BUCKET.get(storageKey);if(!object)return json({connected:false});const stored=await object.json();return json({connected:true,verifiedAt:stored.verifiedAt,mode:'read-only',calendarCount:stored.calendarCount,addressBookCount:stored.addressBookCount});
 }
 if(request.method!=='POST')throw new AppError(405,'Method not allowed.');
 let credentials;
 if(path==='/api/icloud'){
  const raw=await request.text();if(raw.length>2048)throw new AppError(413,'Request too large.');let body;try{body=JSON.parse(raw);}catch{throw new AppError(400,'Invalid connection request.');}
  if(typeof body.username!=='string'||!body.username.includes('@')||body.username.length>254||typeof body.password!=='string'||!/^\w{4}(-\w{4}){3}$/.test(body.password))throw new AppError(400,'Enter your Apple Account email and a 16-character app-specific password with hyphens.');
  credentials={username:body.username.trim(),password:body.password};
 }else{
  const object=await env.BUCKET.get(storageKey);if(!object)throw new AppError(409,'Connect iCloud first.');credentials=await unseal((await object.json()).credentials,env.ICLOUD_ENCRYPTION_KEY);
 }
 const {calendar,contacts}=await clients(credentials);
 const calendars=await calendar.fetchCalendars(),books=await contacts.fetchAddressBooks();
 const verifiedAt=new Date().toISOString();
 if(path==='/api/icloud'){
  await env.BUCKET.put(storageKey,JSON.stringify({credentials:await seal(credentials,env.ICLOUD_ENCRYPTION_KEY),verifiedAt,calendarCount:calendars.length,addressBookCount:books.length}));
  return json({connected:true,verifiedAt,mode:'read-only',calendarCount:calendars.length,addressBookCount:books.length});
 }
 const events=[],people=[];const start=new Date(),end=new Date(Date.now()+90*86400000);
 for(const c of calendars.slice(0,8)){
  const objects=await calendar.fetchCalendarObjects({calendar:c,timeRange:{start:start.toISOString(),end:end.toISOString()},expand:true});
  for(const object of objects.slice(0,200))events.push(...parseCalendarData(object.data,c.displayName));
  if(events.length>=500)break;
 }
 for(const book of books.slice(0,3)){
  const cards=await contacts.fetchVCards({addressBook:book});for(const card of cards.slice(0,500))if(card.data)people.push(...parseVcard(card.data));if(people.length>=500)break;
 }
 return json({connected:true,checkedAt:verifiedAt,rangeEnd:end.toISOString(),events:events.slice(0,500),contacts:people.slice(0,500),limited:calendars.length>8||books.length>3||events.length>500||people.length>500});
 }catch(error){return json({error:error instanceof AppError?error.message:'Could not read iCloud. Check your app-specific password and try again.'},error instanceof AppError?error.status:502);}}
