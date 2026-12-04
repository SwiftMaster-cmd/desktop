import {AppError} from './item.mjs';
import {normalizeArchive} from './firebase-json.mjs';
import {validId,statuses,recordFields} from './living-context.mjs';
import {safeSourceVersion} from './source-version.mjs';
const fail=(status,message)=>{throw new AppError(status,message);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),x=>x.toString(16).padStart(2,'0')).join('');
const encode=value=>btoa(JSON.stringify(value)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
function decode(value){
 try{if(typeof value!=='string'||! /^[A-Za-z0-9_-]{1,240}$/.test(value))throw Error();const c=JSON.parse(atob(value.replaceAll('-','+').replaceAll('_','/')));if(!object(c)||Object.keys(c).sort().join(',')!=='h,o,s'||! /^[a-f0-9]{64}$/.test(c.h)||! /^[a-f0-9]{64}$/.test(c.s)||!Number.isSafeInteger(c.o)||c.o<1||c.o>1000||encode(c)!==value)throw Error();return c;}catch{fail(400,'Invalid backlink cursor. Restart the backlink lookup.');}
}
export async function prepareContextBacklinks(name,args,uid){
 const fields=['includeBacklinks','backlinkLimit','backlinkCursor'];if(!fields.some(k=>args[k]!==undefined))return null;
 if(name!=='get_context_record')fail(400,'Backlink options are supported only by get_context_record.');
 if(args.includeBacklinks!==undefined&&typeof args.includeBacklinks!=='boolean')fail(400,'includeBacklinks must be boolean.');
 if(args.includeBacklinks!==true){if(args.backlinkLimit!==undefined||args.backlinkCursor!==undefined)fail(400,'Request includeBacklinks before supplying backlink pagination.');return null;}
 if(!validId(args.recordId))fail(400,'Choose a valid Context backlink target.');const limit=args.backlinkLimit??30;
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail(400,'Backlink limit must be 1–100.');const cursor=args.backlinkCursor===undefined?null:decode(args.backlinkCursor);
 if(!uid)fail(401,'A linked Firebase account is required.');const scope=await hash({kind:'context-backlinks-v1',uid,recordId:args.recordId,limit});
 if(cursor&&(cursor.s!==scope||cursor.o%limit!==0))fail(409,'Backlink account, target or page size changed. Restart the backlink lookup.');
 return {recordId:args.recordId,limit,scope,offset:cursor?.o??0,snapshot:cursor?.h??null};
}
export async function contextRecordBacklinks(value,request){
 if(value!==null&&value!==undefined&&(!object(value)||value.records!==undefined&&value.records!==null&&typeof value.records!=='object'))fail(503,'The Context backlink archive format is unavailable.');
 if(new TextEncoder().encode(JSON.stringify(value??{})).length>8_000_000)fail(413,'The Context backlink archive exceeds the installed 8 MB bound.');
 const root=normalizeArchive(value),entries=Object.entries(root.records??{});if(entries.length>1000)fail(413,'Backlinks support the installed bound of 1,000 Context records.');
 if(!Object.hasOwn(root.records??{},request.recordId))fail(404,'Context backlink target not found.');const target=root.records[request.recordId];if(!object(target))fail(503,'The Context backlink target format is unavailable.');
 const rows=[],coverage={status:'complete',recordsInspected:entries.length,invalidRecords:0,invalidLinks:0,unknownVersions:0};
 for(const [id,source]of entries.sort(([a],[b])=>a<b?-1:a>b?1:0)){
  if(!validId(id)||!object(source)){coverage.invalidRecords++;continue;}
  const links=Object.hasOwn(source,'relatedRecords')?source.relatedRecords:[];if(!Array.isArray(links)){coverage.invalidRecords++;continue;}if(links.length>30)fail(413,'A Context source exceeds the installed bound of 30 links; no complete backlink page is available.');
  const relationships=new Set();for(const link of links){if(!object(link)||!recordFields.relatedRecords.items.properties.module.enum.includes(link.module)||!validId(link.recordId)||typeof link.relationship!=='string'||!link.relationship.trim()||link.relationship.length>160){coverage.invalidLinks++;continue;}if(link.module==='livingContext'&&link.recordId===request.recordId)relationships.add(link.relationship);}
  if(!relationships.size)continue;const sourceVersion=safeSourceVersion(source.version);if(sourceVersion===null)coverage.unknownVersions++;
  rows.push({reference:'livingContext:'+id,recordId:id,sourceVersion,title:typeof source.title==='string'?source.title.slice(0,160):'Untitled source record',relationships:[...relationships].sort(),status:statuses.includes(source.status)?source.status:'unknown',reviewStatus:['not-required','needs-review','reviewed','disputed'].includes(source.reviewStatus)?source.reviewStatus:'unknown',knowledgeType:recordFields.knowledgeType.enum.includes(source.knowledgeType)?source.knowledgeType:'unknown',userLocked:source.userLocked===true,deleted:source.deleted===true,readAction:{name:'get_context_record',arguments:{recordId:id}}});
 }
 coverage.status=coverage.invalidRecords||coverage.invalidLinks?'partial':'complete';
 const reference='livingContext:'+request.recordId,targetVersion=safeSourceVersion(target.version),snapshot=await hash({reference,targetVersion,rows,coverage});
 if(request.snapshot!==null&&request.snapshot!==snapshot)fail(409,'Saved backlink evidence changed. Restart the backlink lookup.');
 if(request.offset>=rows.length&&request.offset!==0)fail(409,'Backlink continuation is outside this evidence snapshot. Restart the backlink lookup.');
 const records=rows.slice(request.offset,request.offset+request.limit),next=request.offset+records.length,hasMore=next<rows.length;
 return {record:target,backlinks:{schemaVersion:1,targetReference:reference,targetVersion,sourceModule:'livingContext',records,total:coverage.status==='complete'?rows.length:null,knownMatches:rows.length,coverage,snapshot,hasMore,nextCursor:hasMore?encode({s:request.scope,h:snapshot,o:next}):null,notice:'Explicit saved relatedRecords pointing to this Context identity only; not verified semantic truth or confirmation. Archived, disputed and unknown-version sources retain their labels. Pages bind the projected saved-link/source-metadata snapshot; the original full record is current at each archive read. No traversal, shared cross-module index or source writes.'}};
}
