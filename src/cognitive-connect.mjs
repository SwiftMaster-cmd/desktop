import {AppError} from './item.mjs';
import {safeSourceVersion} from './source-version.mjs';
const modules=['livingContext','foundations','notes','contacts','calendar','reminders'];
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const validRef=v=>typeof v==='string'&&v.length<=160&&modules.includes(v.split(':')[0])&&validId(v.split(':')[1])&&v.split(':').length===2;
// Ephemeral projection from the already-permitted scan, never an additional source read/store.
export function captureConnectionCandidates(rows){
 const candidates=[],seen=new Set();let total=0,sourceTruncated=false;
 for(const id of Object.keys(rows).sort()){
  if(!validId(id))continue;
  const stored=rows[id]?.relatedRecords;sourceTruncated ||= Array.isArray(stored)&&stored.length>30;const links=Array.isArray(stored)?stored.slice(0,30):[];
  const edges=links.flatMap(link=>{const module=link?.module==='harvest'?'contacts':link?.module;return modules.includes(module)&&validId(link?.recordId)&&typeof link.relationship==='string'&&link.relationship.trim()&&link.relationship.length<=160?[{from:'livingContext:'+id,to:module+':'+link.recordId,relationship:link.relationship.trim(),knowledgeType:'observation'}]:[];}).sort((a,b)=>a.to.localeCompare(b.to)||a.relationship.localeCompare(b.relationship));
  for(const edge of edges){const key=JSON.stringify(edge);if(seen.has(key))continue;seen.add(key);total++;if(candidates.length<100)candidates.push(edge);}
 }
 return {candidates,total,truncated:sourceTruncated||total>candidates.length};
}
export function planConnections(scan,permitted,{enabled,mode,unavailable}={}){
 const capture=scan.connectionCandidates??{candidates:[],total:0,truncated:false},coverage={sourceStatus:scan.snapshots.livingContext?'available':permitted.includes('livingContext')?'unavailable':'outside-permissions',total:capture.total,inspected:0,returned:0,unknown:0,excluded:0,truncated:capture.truncated};
 const defer=reason=>({coverage,reason});
 if(!enabled||unavailable||['rest','vent'].includes(mode))return defer('Connect deferred by owner pause, unavailable mode or rest/vent; no relationship inference or model request.');
 if(coverage.sourceStatus!=='available')return defer('Explicit-link source is unavailable or outside permitted coverage; previous history is not empty evidence.');
 const connections=[],refs=new Set();
 for(const edge of capture.candidates.slice(0,100)){
  coverage.inspected++;
  if(!permitted.includes(edge.from.split(':')[0])||!permitted.includes(edge.to.split(':')[0])){coverage.excluded++;continue;}
  const endpoints=[edge.from,edge.to];
  if(endpoints.some(ref=>safeSourceVersion(scan.snapshots[ref.split(':')[0]]?.[ref]?.version)===null||scan.connectionEligibility?.[ref]===false)){coverage.unknown++;continue;}
  if(new Set([...refs,...endpoints]).size>100){coverage.truncated=true;continue;}
  endpoints.forEach(ref=>refs.add(ref));connections.push(edge);
 }
 coverage.returned=connections.length;
 if(!connections.length)return defer('No verifiable permitted explicit links were observed; unknown or missing endpoints are not inferred.');
 const sourceReferences=[...refs].sort(),sourceVersions=Object.fromEntries(sourceReferences.map(ref=>[ref,scan.snapshots[ref.split(':')[0]][ref].version]));
 return {coverage,reason:'Observed explicit saved links only; no new relationship or semantic truth is inferred.',operationInput:{sourceReferences,sourceVersions,question:'Which explicit saved links connect these permitted observed records?'},operationResult:{connections}};
}
export function validateConnectEvidence(input,result,sourceVersions){
 const fail=()=>{throw new AppError(503,'Connect evidence violated its explicit-link observation contract.');};
 if(!input||Object.keys(input).some(k=>!['sourceReferences','sourceVersions','question'].includes(k))||typeof input.question!=='string'||!input.question.trim()||input.question.length>2000||!Array.isArray(input.sourceReferences)||input.sourceReferences.length>100||new Set(input.sourceReferences).size!==input.sourceReferences.length||input.sourceReferences.some(ref=>!validRef(ref))||!input.sourceVersions||Object.keys(input.sourceVersions).length!==input.sourceReferences.length||input.sourceReferences.some(ref=>safeSourceVersion(input.sourceVersions[ref])===null||input.sourceVersions[ref]!==sourceVersions?.[ref]))fail();
 if(!result||Object.keys(result).length!==1||!Array.isArray(result.connections)||!result.connections.length||result.connections.length>100||new Set(result.connections.map(r=>JSON.stringify(r))).size!==result.connections.length)fail();
 for(const r of result.connections)if(!r||Object.keys(r).sort().join(',')!=='from,knowledgeType,relationship,to'||!input.sourceReferences.includes(r.from)||!input.sourceReferences.includes(r.to)||typeof r.relationship!=='string'||!r.relationship.trim()||r.relationship.length>160||r.knowledgeType!=='observation')fail();
}
