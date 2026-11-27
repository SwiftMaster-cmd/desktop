import {AppError} from './item.mjs';
import {heartbeatModules} from './intelligence-heartbeat.mjs';
export const eventKinds=['baseline','source-change','interaction','execution','configuration','action'];
const invalid=message=>{throw new AppError(400,message);};
export function activityFilters(args={}){
 const filters={};
 if(args.module!==undefined){if(!heartbeatModules.includes(args.module))invalid('Choose a supported source module.');filters.module=args.module;}
 if(args.kind!==undefined){if(!eventKinds.includes(args.kind))invalid('Choose a supported event type.');filters.kind=args.kind;}
 if(args.reference!==undefined){if(typeof args.reference!=='string'||! /^(livingContext|foundations|notes|shortcuts|contacts|harvest|calendar|reminders|intelligence|insight|compositions|development):[A-Za-z0-9_-]{1,128}$/.test(args.reference))invalid('Use an exact supported module:recordId reference.');filters.reference=args.reference;}
 if(args.since!==undefined){const value=args.since;if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))invalid('Observed since must be a valid ISO timestamp with a timezone.');const [year,month,day]=value.slice(0,10).split('-').map(Number);if(month<1||month>12||day<1||day>new Date(Date.UTC(year,month,0)).getUTCDate())invalid('Observed since must be a real calendar date.');filters.since=new Date(value).toISOString();}
 return filters;
}
export function activityPage(events,args={}){
 const filters=activityFilters(args),cursor=Number(args.cursor??0),limit=args.limit??30;
 if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isInteger(limit)||limit<1||limit>100)invalid('Use a valid cursor and limit1–100.');
 const moduleOf=ref=>({insight:'intelligence',harvest:'contacts'})[ref.split(':')[0]]??ref.split(':')[0];
 const matches=events.filter(event=>event.sequence>cursor&&(!filters.kind||event.kind===filters.kind)&&(!filters.module||event.module===filters.module||(event.references??[]).some(ref=>moduleOf(ref)===filters.module)||event.source==='ui.page.'+filters.module)&&(!filters.reference||(event.references??[]).includes(filters.reference))&&(!filters.since||Date.parse(event.observedAt)>=Date.parse(filters.since)));
 const records=matches.slice(0,limit),nextCursor=String(records.at(-1)?.sequence??cursor);
 return {records,nextCursor,hasMore:matches.length>records.length,filters};
}
