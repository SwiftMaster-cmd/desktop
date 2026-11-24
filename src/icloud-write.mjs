import ICAL from 'ical.js';
import {AppError} from './item.mjs';
const fail=message=>{throw new AppError(400,message);};
function text(value,max,label,required=false,multiline=false){if(typeof value!=='string'||value.length>max||(!multiline&&/[\r\n]/.test(value))||(required&&!value.trim()))fail(`Enter a valid ${label}.`);return value.trim();}
function component(source){if(typeof source!=='string'||source.length>2_000_000)fail('Source record is too large.');return new ICAL.Component(ICAL.parse(source));}
function eventComponent(root,uid){const rows=root.getAllSubcomponents('vevent').filter(c=>String(c.getFirstPropertyValue('uid'))===uid);const c=rows.find(c=>!c.hasProperty('recurrence-id'))??rows[0];if(!c)throw new AppError(409,'This event is no longer available. Refresh iCloud.');return c;}
function day(value){text(value,10,'date',true);if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)fail('Choose a valid date.');return ICAL.Time.fromDateString(value);}
function instant(value){if(typeof value!=='string'||value.length>40||!/(Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))fail('Choose a time with a timezone.');return ICAL.Time.fromJSDate(new Date(value),true);}
function first(c,name){return c.getFirstPropertyValue(name)??'';}
function nameParts(c){const n=first(c,'n');return Array.isArray(n)?n:['','','','',''];}
export function sourceInfo(type,source,uid){
 const root=component(source);
 if(type==='contact'){
  if(root.name!=='vcard')fail('Invalid contact source.');const parts=nameParts(root);
  return {kind:'contacts',values:{displayName:String(first(root,'fn')),givenName:String(parts[1]??''),familyName:String(parts[0]??''),email:String(first(root,'email')).replace(/^mailto:/i,''),phone:String(first(root,'tel')).replace(/^tel:/i,'')},canEdit:true,canDelete:true};
 }
 const c=eventComponent(root,uid),e=new ICAL.Event(c),recurring=e.isRecurring();
 const guests=c.getAllProperties('attendee').length>0;
 const timeEditable=!recurring&&(e.startDate.isDate||e.startDate.zone.tzid!=='floating'&&e.endDate.zone.tzid!=='floating');
 const last=e.endDate.clone();if(last.isDate)last.adjust(-1,0,0,0);
 return {kind:'events',recurring,timeEditable,canEdit:!guests,canDelete:!guests,
  notice:guests?'Manage events with guests in Apple Calendar.':recurring?'Edits and deletion apply to the entire recurring series. Times and recurrence rules are preserved.':!timeEditable?'This event uses an unresolved timezone. Edit its title, details, or location here; manage its time in Apple Calendar.':'Changes save to iCloud and appear on your Apple devices.',
  values:{title:String(e.summary??''),details:String(e.description??''),location:String(first(c,'location')),allDay:e.startDate.isDate,startDate:e.startDate.isDate?e.startDate.toString():'',lastDate:e.startDate.isDate?last.toString():'',startAt:timeEditable&&!e.startDate.isDate?e.startDate.toJSDate().toISOString():'',endAt:timeEditable&&!e.endDate.isDate?e.endDate.toJSDate().toISOString():''}};
}
export function changeSource(type,source,uid,changes){
 if(!changes||typeof changes!=='object'||Array.isArray(changes))fail('Invalid changes.');
 const root=component(source),info=sourceInfo(type,source,uid);
 if(!info.canEdit)throw new AppError(422,info.notice);
 const permitted=type==='contact'?['displayName','givenName','familyName','email','phone']:['title','details','location',...(info.timeEditable?['allDay','startDate','lastDate','startAt','endAt']:[])];
 if(Object.keys(changes).some(k=>!permitted.includes(k)))fail('One or more fields cannot be changed for this record.');
 if(type==='contact'){
  for(const [field,property,max]of [['displayName','fn',160],['email','email',254],['phone','tel',80]])if(Object.hasOwn(changes,field)){
   let value=text(changes[field],max,field,field==='displayName');const prop=root.getFirstProperty(property);
   if(!value){if(prop)root.removeProperty(prop);}else{
    if(property==='tel'&&String(prop?.getFirstValue()??'').startsWith('tel:'))value='tel:'+value;
    root.updatePropertyWithValue(property,value);
   }
  }
  if(Object.hasOwn(changes,'givenName')||Object.hasOwn(changes,'familyName')){
   const parts=[...nameParts(root)];if(Object.hasOwn(changes,'givenName'))parts[1]=text(changes.givenName,160,'first name');if(Object.hasOwn(changes,'familyName'))parts[0]=text(changes.familyName,160,'last name');root.updatePropertyWithValue('n',parts);
   if(!Object.hasOwn(changes,'displayName'))root.updatePropertyWithValue('fn',[parts[1],parts[0]].filter(Boolean).join(' ')||String(first(root,'fn')));
  }
  root.updatePropertyWithValue('rev',new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,''));
 }else{
  const c=eventComponent(root,uid);
  for(const [field,property,max]of [['title','summary',160],['details','description',10000],['location','location',500]])if(Object.hasOwn(changes,field))c.updatePropertyWithValue(property,text(changes[field],max,field,field==='title',field==='details'));
  const timing=['allDay','startDate','lastDate','startAt','endAt'].some(k=>Object.hasOwn(changes,k));
  if(timing){
   if(typeof changes.allDay!=='boolean')fail('Choose timed or all-day.');let start,end;
   if(changes.allDay){start=day(changes.startDate);end=day(changes.lastDate);if(end.compare(start)<0)fail('The last day must not be before the first day.');end.adjust(1,0,0,0);}
   else{start=instant(changes.startAt);end=instant(changes.endAt);if(end.compare(start)<=0)fail('The event must end after it starts.');}
   for(const name of ['dtstart','dtend','duration'])c.removeAllProperties(name);c.addPropertyWithValue('dtstart',start);c.addPropertyWithValue('dtend',end);
  }
  const now=ICAL.Time.fromJSDate(new Date(),true);c.updatePropertyWithValue('last-modified',now);c.updatePropertyWithValue('dtstamp',now);c.updatePropertyWithValue('sequence',Number(first(c,'sequence')||0)+1);
 }
 return root.toString()+'\r\n';
}
export function newSource(type,uid,changes){
 if(type==='contact'){
  const c=new ICAL.Component(['vcard',[],[]]);c.addPropertyWithValue('version','3.0');c.addPropertyWithValue('uid',uid);
  if(!changes.displayName)fail('A display name is required.');
  return changeSource(type,c.toString(),' ',changes);
 }
 if(!changes.title)fail('A title is required.');
 const root=new ICAL.Component('vcalendar');root.addPropertyWithValue('version','2.0');root.addPropertyWithValue('prodid','-//Bossmans Desktop//iCloud//EN');
 const event=new ICAL.Component('vevent');event.addPropertyWithValue('uid',uid);event.addPropertyWithValue('dtstart',ICAL.Time.fromJSDate(new Date(),true));event.addPropertyWithValue('dtend',ICAL.Time.fromJSDate(new Date(Date.now()+3600000),true));root.addSubcomponent(event);
 if(typeof changes.allDay!=='boolean')fail('Event dates are required.');return changeSource(type,root.toString(),uid,changes);
}
