import {AppError} from './item.mjs';
import {sourceId} from './intelligence.mjs';
const fail=message=>{throw new AppError(502,message);};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const text=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.length>max)fail('Discover needs nonempty bounded title, novelty and first-step text.');return v.trim();};
const refs=value=>{if(!Array.isArray(value)||value.length>100||value.some(v=>!sourceId(v)))fail('Discover source identities are invalid.');return [...new Set(value)];};
const version=v=>v===null||typeof v==='number'&&Number.isSafeInteger(v)&&v>=0||typeof v==='string'&&v.length<=64&&(/^\d{1,12}$/.test(v)||Number.isFinite(Date.parse(v)));
const sameMap=(a,b)=>object(a)&&object(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&a[k]===b[k]);
export function discoverSuggestions(records,sourceVersions){
 if(!Array.isArray(records)||records.length>6||!object(sourceVersions)||Object.keys(sourceVersions).length>100||Object.entries(sourceVersions).some(([ref,v])=>!sourceId(ref)||!version(v)))fail('Discover evidence requires a bounded published batch and source versions.');
 return {suggestions:records.map(r=>{if(r.category!=='discovery'||r.knowledge_type!=='recommendation')fail('Typed Discover publishes discovery recommendations only.');const sourceReferences=refs(r.source_record_ids??[]);if(sourceReferences.some(ref=>!Object.hasOwn(sourceVersions,ref)))fail('Discover cited a source that was not supplied.');return {title:text(r.title,160),noveltyReason:text(r.novelty_reason,2000),firstStep:text(r.first_step,2000),sourceReferences};})};
}
export function buildDiscoverEvidence(records,sourceVersions,definitionVersion){
 if(!Number.isSafeInteger(definitionVersion)||definitionVersion<1)fail('Discover definition version is unavailable.');
 const operationResult=discoverSuggestions(records,sourceVersions);
 const publications=records.map(r=>{
  if(typeof r.id!=='string'||!/^ai-radar-[A-Za-z0-9_-]{1,119}$/.test(r.id)||!Number.isSafeInteger(r.version)||r.version<1||r.category!=='discovery'||r.knowledge_type!=='recommendation'||r.userLocked||r.review_status==='disputed')fail('Discover evidence must describe actually accepted Radar recommendations.');
  if(!sameMap(r.source_versions??{},Object.fromEntries((r.source_record_ids??[]).map(ref=>[ref,sourceVersions[ref]]))))fail('Discover publication source versions differ from the supplied evidence.');
  return {id:r.id,version:r.version,knowledgeType:'recommendation',reviewStatus:r.review_status??'unconfirmed'};
 });
 const evidence={schemaVersion:1,operationId:'discover',definitionVersion,executionMethod:'external-ai',operationInput:{domain:'Varied unfamiliar subjects, activities, skills and experiences',sourceReferences:Object.keys(sourceVersions),sourceVersions},operationResult,publications,semanticValidation:{noveltyVerified:false,familiarityKnown:false,truthVerified:false}};
 validateDiscoverEvidence(evidence,{outputIds:publications.map(p=>p.id),sourceVersions,definitionVersion});return evidence;
}
export function validateDiscoverEvidence(evidence,{outputIds,sourceVersions,definitionVersion}={}){
 if(!object(evidence)||Object.keys(evidence).some(k=>!['schemaVersion','operationId','definitionVersion','executionMethod','operationInput','operationResult','publications','semanticValidation'].includes(k))||evidence.schemaVersion!==1||evidence.operationId!=='discover'||evidence.executionMethod!=='external-ai'||!Number.isSafeInteger(evidence.definitionVersion)||evidence.definitionVersion<1||definitionVersion!==undefined&&evidence.definitionVersion!==definitionVersion)fail('Typed Discover evidence is missing, invalid or belongs to another definition.');
 const input=evidence.operationInput,result=evidence.operationResult;
 if(!object(input)||Object.keys(input).some(k=>!['domain','sourceReferences','sourceVersions'].includes(k)))fail('Discover input violated its registered contract.');text(input.domain,2000);const inputRefs=refs(input.sourceReferences);
 if(inputRefs.length!==input.sourceReferences.length||!object(input.sourceVersions)||!sameMap(input.sourceVersions,Object.fromEntries(inputRefs.map(r=>[r,input.sourceVersions[r]])))||Object.values(input.sourceVersions).some(v=>!version(v))||sourceVersions!==undefined&&!sameMap(input.sourceVersions,sourceVersions))fail('Discover source evidence does not match its original receipt.');
 if(!object(result)||Object.keys(result).some(k=>k!=='suggestions')||!Array.isArray(result.suggestions)||result.suggestions.length>6||!Array.isArray(evidence.publications)||evidence.publications.length!==result.suggestions.length)fail('Discover output violated its registered contract.');
 const ids=[];for(let i=0;i<result.suggestions.length;i++){
  const suggestion=result.suggestions[i],publication=evidence.publications[i];if(!object(suggestion)||Object.keys(suggestion).some(k=>!['title','noveltyReason','firstStep','sourceReferences'].includes(k)))fail('Discover suggestion violated its registered contract.');text(suggestion.title,160);text(suggestion.noveltyReason,2000);text(suggestion.firstStep,2000);const references=refs(suggestion.sourceReferences);if(references.length!==suggestion.sourceReferences.length||references.some(r=>!inputRefs.includes(r)))fail('Discover suggestion source traceability is invalid.');
  if(!object(publication)||Object.keys(publication).some(k=>!['id','version','knowledgeType','reviewStatus'].includes(k))||typeof publication.id!=='string'||!/^ai-radar-[A-Za-z0-9_-]{1,119}$/.test(publication.id)||!Number.isSafeInteger(publication.version)||publication.version<1||publication.knowledgeType!=='recommendation'||!['unconfirmed','source-stated','reviewed'].includes(publication.reviewStatus))fail('Discover accepted-publication evidence is invalid.');ids.push(publication.id);
 }
 if(new Set(ids).size!==ids.length||outputIds!==undefined&&(!Array.isArray(outputIds)||JSON.stringify(outputIds)!==JSON.stringify(ids)))fail('Discover output identities do not match its original publication receipt.');
 const semantic=evidence.semanticValidation;if(!object(semantic)||Object.keys(semantic).length!==3||semantic.noveltyVerified!==false||semantic.familiarityKnown!==false||semantic.truthVerified!==false)fail('Discover cannot claim verified novelty, familiarity or personal truth.');return evidence;
}
