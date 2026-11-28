import {changedReviewBriefing,unavailableChangedReviews} from './review-briefing.mjs';
import {AppError} from './item.mjs';
import {assembleBriefing} from './briefing.mjs';
export const briefingModules=['livingContext','calendar','reminders','notes','foundations','contacts','harvest'];
export const briefingCursorPattern='^\\d{1,12}(?:\\.\\d{1,4})?$';
const fail=(status,message)=>{throw new AppError(status,message);};
export function parseBriefingCursor(value){
 if(typeof value!=='string'||!new RegExp(briefingCursorPattern).test(value))fail(400,'Use an event cursor or the exact nextCursor returned by an incremental briefing.');
 const [sequence,offset=0]=value.split('.').map(Number);return {sequence,offset};
}
const references=event=>['source-change','action'].includes(event.kind)?[...new Set((event.references??[]).filter(ref=>typeof ref==='string'&&/^(livingContext|calendar|reminders|notes|foundations|contacts|harvest):[A-Za-z0-9_-]{1,128}$/.test(ref)).map(ref=>ref.replace(/^harvest:/,'contacts:')))].sort():[];
export function planBriefingChanges(root,args){
 const {sequence,offset}=parseBriefingCursor(args.sinceCursor),limit=args.maxRecords??30;
 if(sequence>root.sequence)fail(409,'The briefing cursor is ahead of committed event history. Preserve it and verify the linked account; do not reset it silently.');
 const events=root.events.slice().sort((a,b)=>a.sequence-b.sequence);
 if(offset){const event=events.find(e=>e.sequence===sequence);if(!event||offset>=references(event).length)fail(400,'The within-event briefing cursor is invalid. Use the exact returned nextCursor.');}
 const pending=events.filter(e=>e.sequence>sequence||offset&&e.sequence===sequence),changes=new Map();let nextCursor=args.sinceCursor,scanned=0,ignored=0,stopped=false;
 for(const event of pending){
  if(scanned>=200){stopped=true;break;}scanned++;const refs=references(event),start=event.sequence===sequence?offset:0;
  if(!refs.length){ignored++;nextCursor=String(event.sequence);continue;}
  for(let index=start;index<refs.length;index++){
   const reference=refs[index];if(!changes.has(reference)&&changes.size>=limit){stopped=true;break;}
   changes.set(reference,{reference,eventId:String(event.id).slice(0,80),eventSequence:event.sequence,observedAt:event.observedAt,observedAction:String(event.action??'').slice(0,160),observedVersion:event.currentVersion??null});
   nextCursor=index+1<refs.length?event.sequence+'.'+(index+1):String(event.sequence);
  }
  if(stopped)break;
 }
 return {changes:[...changes.values()],nextCursor,hasMore:stopped,scannedEvents:scanned,ignoredEvents:ignored,eventCursor:String(root.sequence)};
}
export async function incrementalBriefing(args,{readArchive,readRecord,scope}){
 // Validate every caller argument before reading either event metadata or private records.
 assembleBriefing([],args);parseBriefingCursor(args.sinceCursor);
 let root;try{root=(await readArchive()).root;}catch{
  return {...assembleBriefing([],args),...(args.includeReview?{reviewQueue:unavailableChangedReviews(args)}:{}),coverage:briefingModules.map(source=>({source,status:'not-requested',scope:'incremental-selected-records',inspected:0,returned:0})),hasMore:true,incremental:{status:'unavailable',sinceCursor:args.sinceCursor,nextCursor:args.sinceCursor,hasMore:null,changes:[],notice:'Observed change history could not be read. The checkpoint is preserved; no source is assumed empty. Retry without advancing the cursor.'}};
 }
 const plan=planBriefingChanges(root,args),sources=new Map(),changes=[];
 // Bounded individual reads use the existing authorized source reader and its current version.
 for(const change of plan.changes){
  const module=change.reference.split(':')[0];let source=sources.get(module);if(!source){source={module,records:[],inspected:0,unavailable:0};sources.set(module,source);}source.inspected++;
  try{const record=await readRecord(change.reference);if(!record){changes.push({...change,status:'missing',currentVersion:null});continue;}
   const version=record.version??record.updatedAt??null;source.records.push({module,id:change.reference.split(':')[1],reference:change.reference,version,record});changes.push({...change,status:'read',currentVersion:version});
  }catch{source.unavailable++;changes.push({...change,status:'unavailable',currentVersion:null,notice:'This changed source could not be read. Do not treat it as missing or empty.'});}
 }
 const result=assembleBriefing([...sources.values()],args),returned=new Set(result.records.map(r=>r.reference));
 for(const change of changes)if(change.status==='read')change.status=returned.has(change.reference)?'returned':'not-in-current-briefing';
 const unavailable=changes.some(c=>c.status==='unavailable');
 result.coverage=briefingModules.map(module=>{const source=sources.get(module);return {source:module,status:!source?'not-requested':source.unavailable===source.inspected?'unavailable':source.unavailable?'partial':'available',scope:'incremental-selected-records',inspected:source?.inspected??0,returned:result.records.filter(r=>r.reference.startsWith(module+':')).length,unavailable:source?.unavailable??0,truncated:false};});
 result.hasMore=unavailable||plan.hasMore;
 result.incremental={...plan,status:unavailable?'partial':'available',sinceCursor:args.sinceCursor,nextCursor:unavailable?args.sinceCursor:plan.nextCursor,hasMore:unavailable||plan.hasMore,changes,notice:unavailable?'A changed source is unavailable. Retry this page; its checkpoint was not advanced.':"Only current eligible records identified by observed source/action references are included. Missing and filtered records remain explicit change identities. Baselines and unrelated UI/configuration events do not imply record changes. Keep mode/focus/window options unchanged while continuing nextCursor. Observed polling can miss intermediate edits; this is not continuous conversation ingestion."};
 if(args.includeReview)result.reviewQueue=await changedReviewBriefing([...sources.values()],changes,args,{scope,incremental:result.incremental});
 return result;
}
