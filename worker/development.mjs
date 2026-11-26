import {reviewSnapshot,applyReviewMutation} from '../src/development-review.mjs';
import {callConnector} from './connector.mjs';
import {AppError} from '../src/item.mjs';
import {developmentGraph,applyDevelopmentMutation,stages} from '../src/development.mjs';
import {verifiedFirebaseUser} from './firebase-identity.mjs';
const schema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const str=(maxLength=4000)=>({type:'string',maxLength});
const id=str(128),requestId={type:'string',pattern:'^[A-Za-z0-9_-]{16,80}$'},version={type:'integer',minimum:1};
const changes=schema({kind:{type:'string',enum:['tool','feature','connection']},title:str(160),summary:str(),parentId:id,from:id,to:id,status:{type:'string',enum:stages},progressNote:str(),source:str(),evidence:str()});
const tool=(name,description,inputSchema,readOnly=true)=>({name,description,inputSchema,annotations:{readOnlyHint:readOnly,...(!readOnly?{destructiveHint:false}:{} )}});
export const developmentTools=[
 tool('get_development_review','Read the scheduled Codex review configuration and saved run evidence. A linked schedule or saved report does not prove a live worker process. Check enabled before reviewing or editing proposals; respect pause.',schema({limit:{type:'integer',minimum:1,maximum:50}})),
 tool('configure_development_review','Link a saved Codex automation ID, or pause/resume proposal reviews when the owner requests it. This only controls the site-side review gate; use Codex automation tools to create/change the actual schedule. Never enable code implementation or deployment through this tool.',schema({expectedVersion:{type:'integer',minimum:0},enabled:{type:'boolean'},cadenceMinutes:{type:'integer',enum:[60,120,240,1440]},automationId:{type:['string','null'],maxLength:160},requestId},['expectedVersion','enabled','requestId']),false),
 tool('record_development_review','After actually inspecting authorized development evidence, save an updated, no-change, blocked or failed review report. Requires reviews enabled; does not modify code, complete gaps or grant access. Evidence must contain safe source references, not personal data or credentials. Reuse the requestId on retries.',schema({outcome:{type:'string',enum:['no-change','updated','blocked','failed']},summary:str(2000),evidence:str(4000),observedCommit:str(64),proposalIds:{type:'array',maxItems:20,items:id},requestId},['outcome','summary','evidence','requestId']),false),
 tool('get_development_overview','Inspect live tool/access counts, development coverage, depth, known gaps and conversation-driven proposals. Code availability is distinct from provider authorization and reported progress. Use this before proposing tools. No personal record contents or secrets are returned.',schema()),
 tool('get_development_graph','Read the current parent/child hierarchy and directed integration links, with implemented, missing, planned and reported states. IDs can be used as parents or connection endpoints. Depth is hierarchy depth, not an evaluation of personal focus.',schema()),
 tool('get_development_item','Read a proposed development item and current version, or inspect an immutable live graph node. Live action schemas are available through get_schema.',schema({id},['id'])),
 tool('submit_feature_request','Save a tool, feature or missing connection suggested by the conversation. Inspect current development tools first, reuse existing proposals, attach conversation provenance, and describe scope. This records development work; it does not implement code or connect providers. Do not store credentials or unrelated personal details.',schema({changes:{...changes,required:['kind','title','source']},requestId},['changes','requestId']),false),
 tool('update_development_item','Maintain a proposal’s parent, connections, stage and progress from conversation or development evidence. Read first; supply expectedVersion and a stable requestId. done requires evidence and is always reported progress, never proof of deployment or authorization. Cannot change live registry nodes.',schema({id,expectedVersion:version,changes,requestId},['id','expectedVersion','changes','requestId']),false),
 tool('get_development_history','Read immutable proposal revisions, newest first, with version pagination.',schema({id,beforeVersion:version,limit:{type:'integer',minimum:1,maximum:100}},['id']))
];
const key=uid=>{if(typeof uid!=='string'||!uid||uid.length>128)throw new AppError(401,'A verified account is required.');return 'user-development/'+encodeURIComponent(uid)+'.json';};
export async function readDevelopment(env,uid){const object=await env.BUCKET.get(key(uid));const root=object?await object.json():{format:'desktop-development',schemaVersion:1,items:{},revisions:{},operations:{}};if(root.format!=='desktop-development'||root.schemaVersion!==1)throw new AppError(503,'Development archive needs an upgrade.');return {root,object};}
export async function callDevelopment(name,args,token,env,tools,actor='assistant',caller=null){
 const {root,object}=await readDevelopment(env,token.user_id);
 const items=Object.values(root.items),graph=()=>developmentGraph(tools,items);
 if(name==='get_development_review')return reviewSnapshot(root,args);
 if(['configure_development_review','record_development_review'].includes(name)){const result=await applyReviewMutation(root,name,args,{actor});if(!result.replayed)await saveDevelopmentRoot(env,token.user_id,result.root,object);return {...reviewSnapshot(result.root),replayed:result.replayed,receipt:result.receipt};}
 if(name==='get_development_graph')return {...graph(),items,review:reviewSnapshot(root),runtimeAccess:await developmentAccess(token,env,caller),checkedAt:new Date().toISOString(),accessNotice:'This request authenticated your linked Firebase account. Read/write counts describe published code, not successful runtime authorization for each action. Provider authorization has not been probed.'};
 if(name==='get_development_overview'){const g=graph();return {review:reviewSnapshot(root),runtimeAccess:await developmentAccess(token,env,caller),checkedAt:new Date().toISOString(),metrics:g.metrics,distribution:g.distribution,stages:Object.fromEntries(stages.map(s=>[s,items.filter(i=>i.status===s).length])),items,knownGaps:g.nodes.filter(n=>n.implementation==='gap'),accessNotice:'Published action schemas, not per-action permission probes. Use get_connection_status, get_site_ai_status and get_icloud_connection for runtime setup. No automatic access to every conversation or autonomous code deployment.'};}
 if(name==='get_development_item'||name==='get_development_history'){
  const record=Object.hasOwn(root.items,args.id)?root.items[args.id]:null;
  if(name==='get_development_item'){const node=record??graph().nodes.find(n=>n.id===args.id);if(!node)throw new AppError(404,'Development item not found.');return {record:node,...(!record?{immutable:true,relationships:graph().edges.filter(e=>e.from===args.id||e.to===args.id)}:{})};}
  if(!record)throw new AppError(404,'Proposal not found. Live registry nodes do not have proposal history.');
  if(args.limit!==undefined&&(!Number.isInteger(args.limit)||args.limit<1||args.limit>100)||args.beforeVersion!==undefined&&(!Number.isInteger(args.beforeVersion)||args.beforeVersion<1))throw new AppError(400,'Invalid history pagination.');
  const all=root.revisions[args.id].filter(r=>!args.beforeVersion||r.version<args.beforeVersion).slice().reverse(),revisions=all.slice(0,args.limit??30);return {record,revisions,hasMore:all.length>revisions.length,nextBeforeVersion:all.length>revisions.length?revisions.at(-1).version:null};
 }
 if(!['submit_feature_request','update_development_item'].includes(name))throw new AppError(404,'Unknown development action.');
 if(name==='submit_feature_request'&&args.id||name==='update_development_item'&&!args.id)throw new AppError(400,'Choose create or update correctly.');
 const result=applyDevelopmentMutation(root,args,tools,{actor});if(result.replayed)return {record:result.record,replayed:true};
 await saveDevelopmentRoot(env,token.user_id,result.root,object);return {record:result.record,replayed:false};
}
async function saveDevelopmentRoot(env,uid,root,object){
 const body=JSON.stringify(root);if(Object.keys(root.items).length>300||new TextEncoder().encode(body).length>8_000_000)throw new AppError(413,'Development archive capacity reached. No history was removed; a storage upgrade is needed.');
 if(object&&!object.etag)throw new AppError(503,'Archive version could not be verified.');
 const stored=await env.BUCKET.put(key(uid),body,{onlyIf:object?{etagMatches:object.etag}:new Headers({'If-None-Match':'*'}),httpMetadata:{contentType:'application/json',cacheControl:'private, no-store'}});
 if(!stored)throw new AppError(409,'Development changed in another chat/window. Refresh and retry using the same requestId.');

}
export async function developmentAccess(token,env,caller){
 if(!caller)return [];
 const rows=await Promise.all([
  (async()=>{try{const object=await env.BUCKET.get('chatgpt-links/'+encodeURIComponent(caller)+'.json'),link=object?await object.json():null;return {id:'connector',state:link?.uid===token.user_id?'configured':'not-configured',detail:link?.uid===token.user_id?'ChatGPT link saved for this Firebase account. This metadata check does not execute every tool.':'No matching ChatGPT link saved for this account.'};}catch{return {id:'connector',state:'unknown',detail:'Could not check the saved ChatGPT link. Retry in Connections.'};}})(),
  (async()=>{try{const v=await callConnector('get_site_ai_status',{},token,env,caller);return {id:'ai',state:v.configured?'configured':'not-configured',detail:v.configured?'API key is saved; no paid request or key validation performed.':'Add an API key in Settings to use website AI.',verifiedAt:v.savedAt};}catch{return {id:'ai',state:'unknown',detail:'Could not check saved AI configuration.'};}})(),
  (async()=>{try{const v=await callConnector('get_icloud_connection',{},token,env,caller);return {id:'icloud',state:v.connected?'configured':'not-configured',detail:v.connected?'Saved Calendar & Contacts authorization. No live Apple read or write performed by this check.':'Connect Calendar & Contacts in Connections.',verifiedAt:v.verifiedAt??null};}catch{return {id:'icloud',state:'unknown',detail:'Could not read saved iCloud authorization. Check Connections; do not assume disconnected.'};}})()
 ]);return [{id:'firebase',state:'authenticated',detail:'Firebase identity verified for this request. Per-record rules and provider access are still enforced.'},...rows];
}
export async function handleDevelopment(request,env,tools){try{
 const url=new URL(request.url);if(!['GET','POST'].includes(request.method))throw new AppError(405,'Method not allowed.');
 if(request.method==='POST'&&request.headers.get('origin')!==url.origin)throw new AppError(403,'Cross-site request rejected.');
 const {uid,idToken,caller}=await verifiedFirebaseUser(request);let action,args;
 if(request.method==='GET'){action=url.searchParams.get('action')??'get_development_graph';try{args=JSON.parse(url.searchParams.get('args')??'{}');}catch{throw new AppError(400,'Invalid arguments.');}}
 else{const raw=await request.text();if(raw.length>30000)throw new AppError(413,'Development request too large.');let input;try{input=JSON.parse(raw);}catch{throw new AppError(400,'Send valid JSON.');}action=input.action;args=input.args;}
 const definition=developmentTools.find(t=>t.name===action);if(!definition)throw new AppError(404,'Unknown development action.');if(request.method==='GET'&&!definition.annotations.readOnlyHint)throw new AppError(405,'Writes require POST.');
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||(definition.inputSchema.required??[]).some(k=>args[k]===undefined))throw new AppError(400,'Arguments do not match the live development schema.');
 return Response.json(await callDevelopment(action,args,{user_id:uid,id_token:idToken},env,tools,'user',caller),{headers:{'Cache-Control':'private, no-store'}});
 }catch(e){return Response.json({error:e instanceof AppError?e.message:'Development could not be loaded. Try refreshing.'},{status:e instanceof AppError?e.status:500,headers:{'Cache-Control':'private, no-store'}});}}
