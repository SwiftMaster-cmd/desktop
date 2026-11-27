import {mutateContext} from '../../src/living-context.mjs';
export class CompositionBucket {
 objects=new Map();revision=0;conflictOnce=false;
 async get(key){const item=this.objects.get(key);return item?{etag:item.etag,json:async()=>JSON.parse(item.body)}:null;}
 async put(key,body,options){const old=this.objects.get(key);if(this.conflictOnce){this.conflictOnce=false;return null;}if(old&&options.onlyIf?.etagMatches!==old.etag||!old&&!(options.onlyIf instanceof Headers))return null;const etag=String(++this.revision);this.objects.set(key,{body,etag});return {etag};}
}
export function compositionFixture(){
 const uid='composition-owner',token={user_id:uid,id_token:'synthetic-token'},env={BUCKET:new CompositionBucket()},db=new Map(),calls=[],unavailable=new Set();let sequence=0,bumpOnce=false,sawContextCollection=false;
 const source={type:'user-entry',reference:'synthetic-fixture',excerpt:'A synthetic statement for composition tests.'};
 let context={};for(const [id,record]of [
  ['priority',{category:'priorities',title:'An easy pace',summary:'I want friendly, low-pressure conversations.',knowledgeType:'user-statement',source}],
  ['work',{category:'circumstances',title:'Synthetic workplace',recordType:'environment',environmentKind:'work',knowledgeType:'user-statement',source}],
  ['member',{category:'relationships',title:'Explicit colleague role',recordType:'membership',environmentId:'work',environmentRole:'Colleague',knowledgeType:'user-statement',relatedRecords:[{module:'contacts',recordId:'person',relationship:'member'}],source}]
 ])context=mutateContext(context,{type:'create',id,record},{uid,now:'2026-11-27T00:00:00.000Z'}).root;
 db.set('user-context/'+uid,{value:context,etag:'context-1'});
 db.set('user-people/'+uid+'/contacts',{value:{person:{id:'person',displayName:'Synthetic colleague',updatedAt:'2026-11-27T00:00:00.000Z',qualities:{Peace:{notes:'A synthetic kind experience',canFind:true,haveFound:true}}}},etag:'people-1'});
 const idea={id:'fixture-radar',category:'discovery',title:'A tiny sound map',summary:'Notice the sounds around you.',first_step:'Listen for three ordinary sounds.',source_record_ids:['livingContext:priority'],source_versions:{'livingContext:priority':1},knowledge_type:'recommendation',status:'active',review_status:'unconfirmed',priority:'medium',version:1,created_at:'2026-11-27T00:00:00.000Z',updated_at:'2026-11-27T00:00:00.000Z'};
 db.set('user-intelligence/'+uid,{value:{insights:{[idea.id]:idea},revisions:{[idea.id]:{1:idea}}},etag:'intelligence-1'});
 function locate(path){const keys=[...db.keys()].sort((a,b)=>b.length-a.length);const key=keys.find(key=>path===key||path.startsWith(key+'/'));if(!key)return {key:path,item:null,value:null};const item=db.get(key);let value=item.value;for(const part of path.slice(key.length).split('/').filter(Boolean))value=value?.[part];return {key,item,value:value??null};}
 const fetch=async(url,options={})=>{const parsed=new URL(url),path=decodeURIComponent(parsed.pathname).replace(/^\//,'').replace(/\.json$/,'');calls.push({path,method:options.method??'GET'});
  if(parsed.hostname==='securetoken.googleapis.com')return Response.json({project_id:'desktop-6562f',user_id:uid,id_token:token.id_token,refresh_token:'synthetic-refresh'});
  if(parsed.hostname==='identitytoolkit.googleapis.com')return Response.json({users:[{localId:uid}]});
  if([...unavailable].some(prefix=>path.startsWith(prefix)))return Response.json({error:'synthetic unavailable'},{status:403});
  if(path==='user-context/'+uid)sawContextCollection=true;
  if(bumpOnce&&sawContextCollection&&path==='user-context/'+uid+'/records/priority'){bumpOnce=false;const record=db.get('user-context/'+uid).value.records.priority;record.version++;record.summary='A newer synthetic priority.';}
  const found=locate(path);
  if(options.method==='PUT'){if(options.headers['if-match']!==(found.item?.etag??'null-etag'))return Response.json({error:'conflict'},{status:412});const value=JSON.parse(options.body);db.set(path,{value,etag:'write-'+ ++sequence});return Response.json(value);}
  return Response.json(found.value,{headers:{etag:found.item?.etag??'null-etag'}});
 };
 return {uid,token,env,db,calls,unavailable,fetch,bumpDuringRead(){bumpOnce=true;sawContextCollection=false;}};
}
