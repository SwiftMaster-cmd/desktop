// Deterministic retrieval only. Relevance is lexical evidence, never a truth/confidence score.
const stop=new Set('a an and are as at be can did do does for from had has have how i in is it its me my of on or our please tell that the their them there these they this to us was were what when which who with would you your'.split(' '));
export const words=value=>String(value??'').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const stem=w=>w.endsWith('ies')&&w.length>4?w.slice(0,-3)+'y':w.endsWith('s')&&!w.endsWith('ss')&&w.length>3?w.slice(0,-1):w;
const groups=[['grooming','groom','shave','shaving','razor','beard','goatee','mustache','skincare','haircare','hair','scalp','skin','fragrance','cologne'],['routine','ritual','habit','regimen'],['product','brand','shampoo','conditioner','cleanser','moisturizer','sunscreen','razor','fragrance','cologne','deodorant'],['preference','prefer','preferred','favorite','favourite','choice'],['shave','shaving','shaved','shaver'],['moisturizer','moisturiser','moisturizing','moisturising','hydration'],['sunscreen','spf','sun','protection']].map(g=>g.map(stem));
const qualifiers=new Set(['routine','ritual','habit','regimen','preference','prefer','preferred','favorite','favourite','choice','current','recent','detail','information','about'].map(stem));
export function queryTerms(query){return [...new Set(words(query).filter(w=>!stop.has(w)).map(stem).filter(w=>w.length>1&&!stop.has(w)))];}
export const firstText=(...values)=>values.find(v=>typeof v==='string'&&v.trim())??'';
const humanKeys=['title','displayName','name','summary','currentInterpretation','text','details','content','practice','tags','category','description','notes','qualities','reflections','personalReflection','location'];
function strings(value,depth=0){if(depth>5)return '';if(typeof value==='string')return value.slice(0,16000);if(Array.isArray(value))return value.slice(0,100).map(v=>strings(v,depth+1)).join(' ');if(value&&typeof value==='object')return Object.entries(value).filter(([k])=>!/(?:id|version|timestamp|token|password|credential|secret|createdAt|updatedAt)$/i.test(k)).slice(0,100).map(([,v])=>strings(v,depth+1)).join(' ');return '';}
export function topicRelevance(record,query){
 const terms=queryTerms(query);if(!terms.length)return {score:0,matchedTerms:[],expandedConcepts:[],matchedFields:[],exactPhrase:false,method:'deterministic-keyword-concept-v2',notice:'No meaningful topic terms.'};const fields=humanKeys.map(key=>({key,text:strings(record[key]),weight:key==='title'||key==='displayName'?8:key==='tags'?7:4})).filter(f=>f.text).map(f=>{const tokens=words(f.text);return {...f,tokens:new Set(tokens.map(stem)),normalized:tokens.join(' ')};});
 const exact=[],expanded=[],matchedFields=new Set();let score=0;
 for(const term of terms){let direct=0,related=0;const alternatives=new Set(groups.filter(g=>g.includes(term)).flat());alternatives.delete(term);
  for(const field of fields){const tokens=field.tokens;if(tokens.has(term)){direct=Math.max(direct,field.weight);matchedFields.add(field.key);}else if([...alternatives].some(w=>tokens.has(w))){related=Math.max(related,field.weight*.45);matchedFields.add(field.key);}}
  if(direct){exact.push(term);score+=direct;}else if(related){expanded.push(term);score+=related;}
 }
 const anchors=terms.filter(t=>!qualifiers.has(t));if(anchors.length&&!anchors.some(t=>exact.includes(t)||expanded.includes(t)))score=0;const phrase=words(query).join(' '),exactPhrase=!!phrase&&fields.some(f=>f.normalized.includes(phrase));if(exactPhrase)score+=12;
 return {score,matchedTerms:exact,expandedConcepts:expanded,matchedFields:[...matchedFields],exactPhrase,method:'deterministic-keyword-concept-v2',notice:'Keyword and small vocabulary matches explain ordering; they do not establish truth or semantic certainty.'};
}
export function publicRelevance(match,rank){const {score,...evidence}=match;return {...evidence,...(rank?{rank}:{})};}
export function briefingEligible(module,r,{now=new Date().toISOString(),windowDays=7}={}){
 if(!r||r.archived||r.reviewStatus==='disputed')return false;const end=new Date(Date.parse(now)+windowDays*86400000).toISOString();
 if(module==='livingContext'){
  if(!['active','dormant','resolved','superseded'].includes(r.status)||r.expiresAt&&r.expiresAt<=now)return false;
  if(r.timeframe==='past')return true;if(r.timeframe==='future')return r.status==='active';
  return r.status==='active'&&!(r.validUntil&&r.validUntil<=now)&&!(r.validFrom&&r.validFrom>now);
 }
 if(module==='calendar')return !!(r.startAt&&r.endAt&&r.endAt>now&&r.startAt<end);
 if(module==='reminders')return !r.completed&&!(r.dueAt&&r.dueAt>end);
 return module!=='foundations'||r.status!=='retired';
}
export function projectRecallRecord(row,{now=new Date().toISOString(),focus='',relevance=null}={}){
 const r=row.record??{},updatedAt=r.updatedAt??r.updated_at??null,reviewAfter=r.reviewAfter??r.review_after??null,expiresAt=r.expiresAt??r.expires_at??null;
 const age=updatedAt&&Number.isFinite(Date.parse(updatedAt))?Math.max(0,(Date.parse(now)-Date.parse(updatedAt))/86400000):null;
 return {reference:row.reference,module:row.module,version:row.version??r.version??updatedAt,title:firstText(r.title,r.displayName,r.name).slice(0,160),summary:firstText(r.summary,r.currentInterpretation,r.text,r.details,r.content,r.practice,r.notes,strings(r.qualities),strings(r.reflections),r.description).slice(0,1200),updatedAt,knowledgeType:r.knowledgeType??(row.module==='foundations'?'personal-foundation':'stored-record'),reviewStatus:r.reviewStatus??null,source:r.source?{type:r.source.type,reference:r.source.reference,observedAt:r.source.observedAt}:null,freshness:{checkedAt:now,sourceUpdatedAt:updatedAt,lastConfirmedAt:r.lastConfirmedAt??null,reviewAfter,expiresAt,reviewDue:reviewAfter?reviewAfter<=now:null,expired:!!(expiresAt&&expiresAt<=now),ageDays:age===null?null:Math.floor(age),notice:'Retrieval time and record age do not confirm that the content is still true.'},...(focus?{relevance:publicRelevance(relevance??topicRelevance(r,focus))}:{})};
}
