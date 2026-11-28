import {AppError} from '../src/item.mjs';
import {inboxArguments,sharedInboxPage} from '../src/shared-inbox.mjs';
import {readContextArchive} from './living-context.mjs';
import {readIntelligenceArchive} from './intelligence.mjs';
import {readFoundations} from './foundations.mjs';
export async function readSharedInbox(args,token,env){
 const options=inboxArguments(args); // Validate before any account archive reads.
 if(!token?.user_id||!token.id_token)throw new AppError(401,'A linked account is required for Shared Inbox.');
 const sources=await Promise.all(options.modules.map(async module=>{try{
  const {root}=await (module==='livingContext'?readContextArchive(token):module==='intelligence'?readIntelligenceArchive(token):readFoundations(env,token.user_id));
  return {module,records:root[module==='livingContext'?'records':module==='intelligence'?'insights':'entries']??{}};
 }catch{return {module,error:true};}}));
 return sharedInboxPage(sources,args,{scope:token.user_id});
}
