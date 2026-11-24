import ICAL from 'ical.js';
export function parseCalendarData(source,calendarName='iCloud'){
 if(typeof source!=='string'||source.length>2_000_000)throw new Error('Calendar response too large.');
 const component=new ICAL.Component(ICAL.parse(source));
 return component.getAllSubcomponents('vevent').slice(0,500).map(c=>{
  const event=new ICAL.Event(c),start=event.startDate,end=event.endDate;
  const importable=!start.isDate&&start.zone.tzid!=='floating'&&end.zone.tzid!=='floating'&&!event.isRecurring();
  return {sourceUid:String(event.uid??'').slice(0,200),title:String(event.summary||'Untitled event').slice(0,160),
   startText:start.toString(),endText:end.toString(),allDay:start.isDate,importable,
   startAt:importable?start.toJSDate().toISOString():'',endAt:importable?end.toJSDate().toISOString():'',
   timeZone:'UTC',calendarName:String(calendarName).slice(0,160),location:String(c.getFirstPropertyValue('location')??'').slice(0,500),details:String(event.description??'').slice(0,9800)};
 });
}
