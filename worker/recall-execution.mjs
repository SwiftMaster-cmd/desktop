import {queryTerms,projectRecallRecord} from '../src/recall.mjs';
import {cognitiveOperation,attachRecallReceipt} from '../src/cognitive-operations.mjs';
import {fingerprint,validRequest,fail,appendEvent} from '../src/intelligence-heartbeat.mjs';
export async function executeRecall(args,{transact,readBriefing,readRecord,tools,actor='assistant'}){
 if(typeof args.query!=='string'||!args.query.trim()||args.query.length>2000||!queryTerms(args.query).length||!Number.isInteger(args.expectedVersion)||args.expectedVersion<1||!validRequest(args.requestId)||args.limit!==undefined&&(!Number.isInteger(args.limit)||args.limit<1||args.limit>100))fail(400,'Use a meaningful topic (up to2000 characters), current Recall definition version, limit1–100 and stable requestId.');
 const hash=await fingerprint({name:'run_cognitive_recall',args}),attemptId=crypto.randomUUID(),startedAt=new Date().toISOString();
 const reserved=await transact(root=>{
  const prior=root.operations[args.requestId];if(prior){if(prior.fingerprint!==hash)fail(409,'This requestId belongs to a different operation.');if(prior.state==='complete')return {replayed:true,result:prior.result};if(Date.parse(prior.leaseExpiresAt)>Date.now())fail(409,'This Recall request is still running. Retry the same requestId; do not create a duplicate.');}
  const definition=cognitiveOperation(root,'recall',tools);if(definition.version!==args.expectedVersion)fail(409,'Recall definition changed. Read its current version before executing.');
  if(!definition.runner.enabled||definition.executionMethod!=='algorithm')fail(409,'The installed Recall runner is unavailable. Inspect the live registry.');
  root.operations[args.requestId]={fingerprint:hash,kind:'recall',state:'running',attemptId,definitionVersion:definition.version,startedAt,leaseExpiresAt:new Date(Date.now()+120000).toISOString(),attempts:(prior?.attempts??0)+1};return {definitionVersion:definition.version};
 });
 const hydrate=async savedResult=>{
  const result=structuredClone(savedResult),records=[];
  // The existing receipt/cache stores identities and evidence, not another copy of personal records.
  for(let i=0;i<result.records.length;i+=8){const batch=await Promise.all(result.records.slice(i,i+8).map(async d=>{try{const current=await readRecord(d.reference),version=current?.version??current?.updatedAt??null;if(!current)return {...d,contentStatus:'source-missing',summary:null};if(d.version===null)return {...d,contentStatus:'version-unavailable',summary:null};if(version!==d.version)return {...d,contentStatus:'source-changed',currentVersion:version,summary:null};const p=projectRecallRecord({reference:d.reference,module:d.module,version,record:current},{now:result.asOf,focus:args.query});return {...d,title:p.title,summary:p.summary,contentStatus:'same-version',revalidatedAt:new Date().toISOString()};}catch{return {...d,contentStatus:'unavailable',summary:null};}}));records.push(...batch);}
  return {...result,records,replayed:true,notice:'Reused the original execution receipt. Content is re-read only at its recorded version; changed or unavailable records are marked explicitly. Use a new requestId for a new Recall.'};
 };
 if(reserved.replayed)return hydrate(reserved.result);
 let brief,error=null;try{brief=await readBriefing({focus:args.query,maxRecords:args.limit??30});}catch{error='The briefing could not be retrieved. No source records were assumed empty.';brief={asOf:new Date().toISOString(),records:[],sourceVersions:{},coverage:[],hasMore:false};}
 const records=brief.records??[],unavailableSources=(brief.coverage??[]).filter(c=>c.status==='unavailable').map(c=>c.source);
 const failed=!!error||!brief.coverage?.some(c=>c.status!=='unavailable'),status=failed?'failed':unavailableSources.length?'partial':'complete';
 const result={operationId:'recall',definitionVersion:reserved.definitionVersion,retrieval:brief.retrieval??null,asOf:brief.asOf,records,sourceVersions:brief.sourceVersions??{},unavailableSources,coverage:brief.coverage??[],hasMore:!!brief.hasMore,status,receiptId:'recall_'+args.requestId,notice:error??(status==='partial'?'Some sources could not be read. Matching available records are returned; unavailable sources are not empty.':records.length?'Matched saved records. Preserve review status, uncertainty and source versions before using or editing them.':'No matching eligible records were found in the checked sources. This does not establish that the information has never been saved.')};
 const saved=await transact(root=>{
  const operation=root.operations[args.requestId];if(operation?.state==='complete')return {...operation.result,replayed:true};if(operation?.attemptId!==attemptId)fail(409,'The Recall attempt lease changed. Retry the original requestId.');
  const refs=[...new Set(records.map(r=>r.reference))],finishedAt=new Date().toISOString();
  const receipt={id:result.receiptId,cognitiveOperationId:'recall',definitionVersion:reserved.definitionVersion,kind:'cognitive-operation',attempts:operation.attempts,executionMethod:'algorithm',retrievalMethod:brief.retrieval?.method??null,status:failed?'failed':'complete',coverageStatus:status,startedAt,finishedAt,durationMs:Date.parse(finishedAt)-Date.parse(startedAt),sourceReferences:refs,sourceVersions:result.sourceVersions,sourceCoverage:result.coverage,unavailableSources,outputIds:refs,resultCount:records.length,notice:result.notice};
  root.runs.push(receipt);attachRecallReceipt(root,receipt,{actor});
  appendEvent(root,{kind:'execution',action:'cognitive.recall',actor:actor==='worker'?'worker':actor==='user'?'website':'connector',source:'cognitive-registry',operationId:args.requestId,references:refs,summary:'An explicit algorithmic Recall and its source coverage were recorded. Source records were not changed.'});
  // Cache traceability, relevance and freshness only; source text remains authoritative in its original module.
  const descriptors=records.map(({title,summary,...r})=>r);const cached={...result,records:descriptors};root.operations[args.requestId]={...operation,state:'complete',result:cached};return {...result,executionStatus:cognitiveOperation(root,'recall',tools).executionStatus};
 });return saved.replayed?hydrate(saved):saved;
}
