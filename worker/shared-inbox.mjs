import {AppError} from '../src/item.mjs';
import {inboxArguments,sharedInboxPage,inboxModules,inboxReasons} from '../src/shared-inbox.mjs';
import {readContextArchive} from './living-context.mjs';
import {readIntelligenceArchive} from './intelligence.mjs';
import {readFoundations} from './foundations.mjs';
const schema=properties=>({type:'object',properties,required:[],additionalProperties:false});
export const sharedInboxTools=[{name:'get_shared_inbox',description:'Read-only Shared Inbox: federate existing Living Context, Foundations and Intelligence/Radar review records without copying or changing sources. Use literal query or optional deterministic topic focus; filter before limits; continue exact snapshot-bound cursors or restart after 409. Partial/unavailable coverage never means empty and does not advance checkpoints. Returns current versions, real review reasons, uncertainty and existing full-record/history actions. No approval, deferral, task creation, AI or notifications. Dedicated workflow/UI and proposed-action storage remain planned.',inputSchema:schema({modules:{type:'array',items:{type:'string',enum:inboxModules},minItems:1,maxItems:3},reasons:{type:'array',items:{type:'string',enum:inboxReasons},minItems:1,maxItems:4},query:{type:'string',maxLength:500},focus:{type:'string',maxLength:2000},limit:{type:'integer',minimum:1,maximum:100},cursor:{type:'string',pattern:'^[A-Za-z0-9_-]{1,240}$'}}),annotations:{readOnlyHint:true}}];
export async function readSharedInbox(args,token,env){
 const options=inboxArguments(args); // Validate before any account archive reads.
 if(!token?.user_id||!token.id_token)throw new AppError(401,'A linked account is required for Shared Inbox.');
 const sources=await Promise.all(options.modules.map(async module=>{try{
  const {root}=await (module==='livingContext'?readContextArchive(token):module==='intelligence'?readIntelligenceArchive(token):readFoundations(env,token.user_id));
  return {module,records:root[module==='livingContext'?'records':module==='intelligence'?'insights':'entries']??{}};
 }catch{return {module,error:true};}}));
 return sharedInboxPage(sources,args,{scope:token.user_id});
}
