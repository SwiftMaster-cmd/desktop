import {compositionFixture} from './composition-fixture.mjs';
import {sealAI} from '../../worker/ai.mjs';
export class HeartbeatBucket{
 objects=new Map();revision=0;conflicts=0;
 async get(key){const row=this.objects.get(key);return row?{etag:row.etag,json:async()=>JSON.parse(row.body)}:null;}
 async put(key,body,options={}){const old=this.objects.get(key);if(this.conflicts>0){this.conflicts--;return null;}if(options.onlyIf?.etagMatches!==undefined&&old?.etag!==options.onlyIf.etagMatches||options.onlyIf instanceof Headers&&old)return null;const etag='v'+ ++this.revision;this.objects.set(key,{body,etag});return {etag};}
 async delete(key){this.objects.delete(key);}
}
export async function heartbeatFixture(){
 const f=compositionFixture();f.env.BUCKET=new HeartbeatBucket();f.env.AI_ENCRYPTION_KEY='a'.repeat(64);const fetchSource=f.fetch;
 f.providerCalls=0;f.providerFailure=null;f.providerRequests=[];f.beforeProviderResponse=null;
 f.fetch=async(url,options={})=>{if(String(url)==='https://api.openai.com/v1/responses'){
  f.providerCalls++;const body=JSON.parse(options.body);f.providerRequests.push(body);if(f.beforeProviderResponse)await f.beforeProviderResponse();
  if(f.providerFailure==='network')throw new Error('Synthetic network failure');
  if(f.providerFailure)return Response.json({error:'Synthetic provider rejection'},{status:f.providerFailure});
  const input=JSON.parse(body.input),scope=input.scope;const insight={id:'fixture-'+scope,category:scope==='radar'?'discovery':'current_state',title:scope==='radar'?'A synthetic new direction':'A synthetic current perspective',summary:'An optional synthetic perspective, never a user obligation.',reasoning:'Based on the supplied, explicitly permitted sources.',why_now:'Sources were reassessed.',potential_value:'Optional understanding.',novelty_reason:'A varied unfamiliar possibility; familiarity remains unknown.',first_step:'Explore briefly if interested.',radar_domain:'experience',knowledge_type:'recommendation',source_record_ids:input.context.map(r=>r.reference).slice(0,1),suggested_actions:[],alternative_directions:[],tradeoffs:[],confidence:'medium',priority:'medium'};
  return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:50},output:[{content:[{type:'output_text',text:JSON.stringify({insights:[insight]})}]}]});
 }return fetchSource(url,options);};
 f.saveAI=async(shareContext=true,model='gpt-5-mini')=>{const credential=await sealAI({key:'sk-synthetic-not-a-real-provider-key'},f.env.AI_ENCRYPTION_KEY,f.uid);await f.env.BUCKET.put('private-ai/'+f.uid+'.json',JSON.stringify({credential,model,shareContext,savedAt:new Date().toISOString()}));};
 f.root=()=>JSON.parse(f.env.BUCKET.objects.get('user-intelligence-heartbeat/'+f.uid+'.json')?.body??'null');
 return f;
}
