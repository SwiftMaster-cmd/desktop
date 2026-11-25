import {AppError} from './item.mjs';
export const foundationSections=[{id:'principles',name:'Principles'},{id:'realizations',name:'Realizations'},{id:'personalQuotes',name:'Personal quotes'},{id:'internalTensions',name:'Internal tensions'},{id:'relationshipFramework',name:'Relationship framework'},{id:'practices',name:'Practices'},{id:'evolution',name:'Evolution'},{id:'openQuestions',name:'Open questions'}];
const own=(object,key)=>Object.hasOwn(object??{},key)?object[key]:undefined;
const string=(value,max,label,required=false)=>{if(typeof value!=='string'||value.length>max||required&&!value.trim())throw new AppError(400,`${label} must contain ${required?'1–':'0–'}${max} characters.`);return value.trim();};
const link=value=>{if(value===undefined||value==='')return '';if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value))throw new AppError(400,'Choose a valid linked record.');return value;};
export function normalizeFoundation(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new AppError(400,'Enter a foundation record.');
 if(!foundationSections.some(s=>s.id===input.section))throw new AppError(400,'Choose a Foundations section.');
 if(input.status!==undefined&&!['current','revisiting','retired'].includes(input.status))throw new AppError(400,'Choose current, revisiting, or retired.');
 for(const field of ['pinned','archived'])if(input[field]!==undefined&&typeof input[field]!=='boolean')throw new AppError(400,`${field} must be true or false.`);
 if(input.tags!==undefined&&(!Array.isArray(input.tags)||input.tags.length>20))throw new AppError(400,'Use up to 20 tags.');
 const tags=[...new Set((input.tags??[]).map(t=>string(t,60,'Tag',true)))];
 if(input.order!==undefined&&(!Number.isInteger(input.order)||input.order<0||input.order>10000))throw new AppError(400,'Order must be 0–10000.');
 return {section:input.section,title:string(input.title,160,'Title',true),text:string(input.text??'',20000,'Original wording'),practice:string(input.practice??'',4000,'Practice'),originalDate:string(input.originalDate??'',100,'Original date or period'),sourceContext:string(input.sourceContext??'',4000,'Source context'),currentInterpretation:string(input.currentInterpretation??'',10000,'Current interpretation'),tags,status:input.status??'current',pinned:input.pinned??false,archived:input.archived??false,order:input.order??1000,noteId:link(input.noteId),contactId:link(input.contactId),relatedId:link(input.relatedId)};
}
export function applyFoundationUpdate(root,id,input,{actor='assistant',now=new Date().toISOString()}={}){
 if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new AppError(400,'Invalid foundation ID.');
 const previous=own(root.entries,id);
 if(previous&&input.version!==previous.version)throw new AppError(409,'This foundation changed. Refresh and review the latest version before saving.');
 if(!previous&&input.version!==undefined)throw new AppError(404,'Foundation not found.');
 const values=normalizeFoundation({...previous,...input});
 if(values.relatedId===id)throw new AppError(400,'A foundation cannot link to itself.');
 if(values.relatedId&&values.relatedId!==previous?.relatedId){const related=own(root.entries,values.relatedId);if(!related||related.archived)throw new AppError(400,'The related foundation is unavailable.');}
 const contentFields=['section','title','text','practice','originalDate','sourceContext','currentInterpretation','tags','noteId','contactId','relatedId'];
 const changed=!previous||contentFields.some(k=>JSON.stringify(values[k])!==JSON.stringify(previous[k]));
 const reviewed=actor==='browser'&&input.confirmMeaning===true;
 const record={...values,id,origin:previous?.origin??(actor==='assistant'?'assistant-proposed':actor==='import'?'imported':'user'),reviewStatus:reviewed?'reviewed':changed?'needs-review':previous?.reviewStatus??'needs-review',sourceVerification:previous?.sourceVerification??'',createdAt:previous?.createdAt??now,updatedAt:now,version:(previous?.version??0)+1,lastModifiedBy:actor,changeNote:string(input.changeNote??'',2000,'Revision note'),...(previous?.sourcePayload?{sourcePayload:previous.sourcePayload,sourceId:previous.sourceId}:{})};
 return {...root,format:'desktop-foundations',schemaVersion:1,entries:{...root.entries,[id]:record},revisions:{...root.revisions,[id]:{...own(root.revisions,id),[record.version]:record}},updatedAt:now};
}
export async function prepareFoundationImport(doc){
 if(!doc||typeof doc!=='object'||Array.isArray(doc)||doc.schemaVersion!==1||doc.tool?.id!=='foundations')throw new AppError(400,'Choose a Foundations JSON file with schemaVersion 1.');
 const source=string(doc.provenance?.source??'Imported Foundations file',4000,'Provenance');
 const verification=string(doc.provenance?.verification??'Imported source has not been independently verified.',4000,'Verification');
 const entries=[];
 for(const section of foundationSections){
  const rows=doc[section.id]??[];if(!Array.isArray(rows)||rows.length>500)throw new AppError(400,'A Foundations section must contain up to 500 entries.');
  for(const [order,row]of rows.entries()){
   if(section.id==='openQuestions'?typeof row!=='string':!row||typeof row!=='object'||Array.isArray(row))throw new AppError(400,'A Foundations entry is malformed.');
   let title,text,practice='',originalDate='',tags=[];
   switch(section.id){
    case 'principles':title=row.title;text=row.insight;practice=row.practice??'';break;
    case 'realizations':title=row.title;text=row.insight;break;
    case 'personalQuotes':title=row.theme||'Personal quote';text=row.text;originalDate=row.date??'';tags=row.theme?[row.theme]:[];break;
    case 'internalTensions':title=string(row.left,70,'First tension',true)+' / '+string(row.right,70,'Second tension',true);text=row.left+'\n'+row.right;break;
    case 'relationshipFramework':title=row.step;text=row.description;break;
    case 'practices':title=row.name;text=row.purpose;break;
    case 'evolution':title=row.theme;text=row.summary;originalDate=row.period??'';break;
    case 'openQuestions':title=row.length>157?row.slice(0,157)+'…':row;text=row;break;
   }
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(row)))),v=>v.toString(16).padStart(2,'0')).join('');
   const key=typeof row.id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(row.id)?row.id:hash.slice(0,24);
   entries.push({...normalizeFoundation({section:section.id,title,text,practice,originalDate,tags,sourceContext:source,order}),id:section.id+'_'+key,sourceVerification:typeof row.verification==='string'?string(row.verification,4000,'Verification'):verification,sourcePayload:structuredClone(row)});
  }
 }
 if(!entries.length||entries.length>1000)throw new AppError(400,'Import 1–1000 Foundations entries.');
 const sourceId=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(doc)))),v=>v.toString(16).padStart(2,'0')).join('');
 return {entries,sourceId,source:{tool:structuredClone(doc.tool),curatedAt:doc.curatedAt??'',provenance:structuredClone(doc.provenance??{}),originalDocument:structuredClone(doc)}};
}
export function applyFoundationImport(root,prepared,{sourceName='foundations.json',now=new Date().toISOString()}={}){
 let next=root,imported=0;for(const entry of prepared.entries){if(own(next.entries,entry.id))continue;next=applyFoundationUpdate(next,entry.id,entry,{actor:'import',now});const record={...next.entries[entry.id],sourceVerification:entry.sourceVerification,sourcePayload:entry.sourcePayload,sourceId:prepared.sourceId};next.entries[entry.id]=record;next.revisions[entry.id][1]=record;imported++;}
 return {root:{...next,source:root.source??{...prepared.source,sourceName,importedAt:now},sources:{...root.sources,[prepared.sourceId]:{...prepared.source,sourceName,importedAt:root.sources?.[prepared.sourceId]?.importedAt??now}}},imported,skipped:prepared.entries.length-imported};
}
export function foundationList(root,{section='',query='',includeArchived=false,limit=100,offset=0}={}){
 if(section&&!foundationSections.some(s=>s.id===section))throw new AppError(400,'Unknown Foundations section.');
 if(typeof includeArchived!=='boolean')throw new AppError(400,'includeArchived must be true or false.');
 const q=string(query,500,'Search').toLowerCase();if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0||offset>10000)throw new AppError(400,'Choose a valid result range.');
 const records=Object.values(root.entries??{}).filter(r=>(includeArchived||!r.archived)&&(!section||r.section===section)&&(!q||[r.title,r.text,r.practice,r.currentInterpretation,r.sourceContext,...r.tags].join('\n').toLowerCase().includes(q)));
 const order=new Map(foundationSections.map((s,i)=>[s.id,i]));records.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||(order.get(a.section)-order.get(b.section))||a.order-b.order||a.id.localeCompare(b.id));
 const {originalDocument,...source}=root.source??{};
 return {entries:records.slice(offset,offset+limit),total:Object.keys(root.entries??{}).length,matched:records.length,nextOffset:offset+limit<records.length?offset+limit:null,sections:foundationSections,source,reviewNote:'Historical quotes/dates retain their source verification notes. Reviewed means the user confirmed their understanding; it does not independently authenticate historical claims.'};
}
