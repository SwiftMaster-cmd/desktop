import {firebaseConfig} from '../firebase.config.mjs';
import {verifiedFirebaseUser} from './firebase-identity.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
import {onepaySources,onepayFailureReasons,financeError as fail,emptyFinance,unpackFinance,financeStatus,applyFinance} from '../src/onepay.mjs';
const schema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const requestId={type:'string',pattern:'^[A-Za-z0-9_-]{20,80}$'},expectedVersion={type:'integer',minimum:0},accountScope={type:'string',pattern:'^[a-f0-9]{64}$'};
const base={requestId,expectedVersion,accountScope};
export const onepayTools=[
 {name:'get_onepay_status',description:'Inspect private OnePay sync state, exact account binding, freshness and execution receipts. Does not call OnePay or expose credentials.',inputSchema:schema(),annotations:{readOnlyHint:true}},
 {name:'get_onepay_snapshot',description:'Read saved OnePay source data from this linked Firebase account. Explicitly stale/failed results are not empty accounts. No payments or trades. Numeric values retain provider units.',inputSchema:schema({source:{type:'string',enum:Object.keys(onepaySources)}}),annotations:{readOnlyHint:true}},
 {name:'request_onepay_refresh',description:'Request the authorized Linux worker to refresh its fixed read-only sources. The computer must be running; this is not an immediate provider read.',inputSchema:schema(base,Object.keys(base)),annotations:{readOnlyHint:false,destructiveHint:false}},
 {name:'publish_onepay_snapshot',description:'Publish a bounded batch from the authorized Linux OnePay reader. Requires the intended Firebase binding, current version and idempotency key. Rejects credentials; preserves last known data on failures. Does not enable AI sharing.',inputSchema:schema({...base,sources:{type:'array',minItems:5,maxItems:5,items:schema({id:{type:'string',enum:Object.keys(onepaySources)},status:{type:'string',enum:['available','unavailable']},reason:{type:'string',enum:Object.keys(onepayFailureReasons)},data:{type:['object','array']}},['id','status'])}},[...Object.keys(base),'sources']),annotations:{readOnlyHint:false,destructiveHint:false}}
];
async function load(token){
 const url=new URL(firebaseConfig.databaseURL+'/user-finances/'+encodeURIComponent(token.user_id)+'/onepay.json');url.searchParams.set('auth',token.id_token);
 const response=await fetch(url,{headers:{'X-Firebase-ETag':'true'},signal:AbortSignal.timeout(15000)});
 if(!response.ok)fail(response.status===401?401:503,'Firebase finance read failed. Check the account link and published database rules; do not assume this source is empty.');
 const text=await response.text();if(text.length>1400000)fail(413,'Finance archive exceeds the read limit.');return {url,root:unpackFinance(JSON.parse(text)),etag:response.headers.get('etag')};
}
export async function callOnePay(name,args,token,{actor='assistant'}={}){
 if(!token?.user_id||!token.id_token)fail(401,'A linked Firebase account is required.');
 const tool=onepayTools.find(t=>t.name===name),allowed=tool?.inputSchema??(name==='configure_onepay_sync'?schema({...base,enabled:{type:'boolean'}},[...Object.keys(base),'enabled']):null);
 if(!allowed||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(allowed.properties,k))||allowed.required?.some(k=>args[k]===undefined))fail(400,'Use the live OnePay schema.');
 const scope=await fingerprint({purpose:'onepay-sync-account',uid:token.user_id});
 const read=tool?.annotations.readOnlyHint===true;
 if(!read&&(!/^[A-Za-z0-9_-]{20,80}$/.test(args.requestId??'')||!Number.isSafeInteger(args.expectedVersion)||args.expectedVersion<0))fail(400,'Supply a stable request ID and current version.');
 if(!read&&args.accountScope!==scope)fail(403,'The linked Firebase account does not match this worker. No data was saved.');
 if(name==='configure_onepay_sync'&&actor!=='user')fail(403,'Only the owner website can configure this sync.');
 const {url,root,etag}=await load(token);
 if(read){const status=financeStatus(root,scope);if(name==='get_onepay_status')return status;if(args.source!==undefined&&!Object.hasOwn(onepaySources,args.source))fail(400,'Unknown OnePay source.');const p=JSON.parse(root.payload);return {...status,snapshots:Object.fromEntries(Object.entries(p.sources).filter(([id])=>!args.source||id===args.source).map(([id,s])=>[id,{...status.sources[id],data:s.data??null}]))};}
 const mutation=await applyFinance(root,name,args,{actor,hash:await fingerprint({name,args}),hashData:fingerprint});
 if(!mutation.changed)return mutation.result;
 if(!etag)fail(503,'Firebase did not provide the concurrency token. No data was written.');
 const response=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json','if-match':etag},body:JSON.stringify(mutation.root),signal:AbortSignal.timeout(15000)});
 if(!response.ok)fail(response.status===412?409:503,response.status===412?'Finance changed concurrently. Retry the identical request or reload its current version.':'Firebase finance write failed. Retry with the same request ID; check published rules and account access.');
 return mutation.result;
}
export async function handleOnePay(request){
 const json=(v,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'private, no-store'}});
 try{
  const url=new URL(request.url);if(!['GET','POST'].includes(request.method))fail(405,'Method not allowed.');
  if(request.method==='POST'&&request.headers.get('origin')!==url.origin)fail(403,'Cross-site request rejected.');
  const {uid,idToken}=await verifiedFirebaseUser(request);let action,args;
  if(request.method==='GET'){action=url.searchParams.get('action')??'get_onepay_snapshot';args={};if(url.searchParams.has('source'))args.source=url.searchParams.get('source');if(!onepayTools.find(t=>t.name===action)?.annotations.readOnlyHint)fail(400,'Use a supported read action.');}
  else{const text=await request.text();if(text.length>2000)fail(413,'Request too large.');try{({action,args={}}=JSON.parse(text));}catch{fail(400,'Send valid JSON.');}if(!['configure_onepay_sync','request_onepay_refresh'].includes(action))fail(403,'Website writes only control sync or request refresh.');}
  return json(await callOnePay(action,args,{user_id:uid,id_token:idToken},{actor:'user'}));
 }catch(error){return json({error:error.status?error.message:'OnePay snapshot request failed. Previous data was retained.'},error.status??500);}
}
