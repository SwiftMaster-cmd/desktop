const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const instantFromLocal=value=>{if(!value)return '';const date=new Date(value);if(!Number.isFinite(date.getTime()))throw new Error('Invalid time');const iso=date.toISOString();if(localTime(iso)!==value)throw new Error('That local time does not exist in your timezone');return iso;};
const localTime=iso=>{if(!iso)return '';const date=new Date(iso);return new Date(date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);};
export function mountICloudEditor({api,onSaved,toast}){
 const dialog=node('dialog','organizer-dialog icloud-editor');dialog.setAttribute('aria-labelledby','icloud-editor-title');
 const header=node('div','dialog-header'),heading=node('h2','','Edit iCloud');heading.id='icloud-editor-title';const close=node('button','icon-button','×');close.type='button';close.setAttribute('aria-label','Close iCloud editor');header.append(heading,close);dialog.append(header);
 const notice=node('p','icloud-write-notice');dialog.append(notice);
 const form=node('form'),fieldset=node('fieldset','icloud-edit-fields');form.append(fieldset);const fields={},wraps={};
 function input(name,label,type='text',max){const wrap=node('label','organizer-field',label),control=node(type==='textarea'?'textarea':type==='select'?'select':'input');if(!['textarea','select'].includes(type))control.type=type;control.id='icloud-edit-'+name;control.name=name;wrap.htmlFor=control.id;if(max)control.maxLength=max;if(type==='textarea')control.rows=4;wrap.append(control);fieldset.append(wrap);fields[name]=control;wraps[name]=wrap;return control;}
 input('destination','Save in','select');input('title','Title','text',160);input('displayName','Display name','text',160);input('givenName','First name','text',160);input('familyName','Last name','text',160);input('email','First email','email',254);input('phone','First phone','tel',80);
 input('allDay','All-day event','checkbox');input('startAt','Starts','datetime-local');input('endAt','Ends','datetime-local');input('startDate','First day','date');input('lastDate','Last day','date');input('location','Location','text',500);input('details','Details','textarea',10000);
 const timezone=node('p','muted',`Timed events are shown in ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`);fieldset.append(timezone);
 const error=node('p','form-error');error.setAttribute('role','alert');form.append(error);
 const actions=node('div','settings-actions'),save=node('button','button primary','Save to iCloud'),cancel=node('button','button secondary','Cancel'),remove=node('button','button text-danger','Delete from iCloud');save.type='submit';cancel.type=remove.type='button';actions.append(save,cancel,remove);form.append(actions);dialog.append(form);document.body.append(dialog);
 let current=null,baseline='',saving=false,generation=0,opening=false;
 function draft(){
  if(current.kind==='contacts')return Object.fromEntries(['displayName','givenName','familyName','email','phone'].map(k=>[k,fields[k].value]));
  const data={title:fields.title.value,details:fields.details.value,location:fields.location.value};
  if(current.timeEditable){data.allDay=fields.allDay.checked;if(data.allDay){data.startDate=fields.startDate.value;data.lastDate=fields.lastDate.value;}else{data.startAt=instantFromLocal(fields.startAt.value);data.endAt=instantFromLocal(fields.endAt.value);}}
  return data;
 }
 function dateFields(){if(!current)return;const contact=current.kind==='contacts';for(const k of ['allDay','startAt','endAt','startDate','lastDate']){wraps[k].hidden=contact||!current.timeEditable||(k==='allDay'?false:['startDate','lastDate'].includes(k)!==fields.allDay.checked);fields[k].required=!wraps[k].hidden&&k!=='allDay';}timezone.hidden=contact||!current.timeEditable||fields.allDay.checked;}
 function dirty(){try{return current&&(current.creating||JSON.stringify(draft())!==baseline);}catch{return true;}}
 function exit(){if(saving)return;if(dirty()&&!window.confirm('Discard the unsaved iCloud draft?'))return;dialog.close();current=null;}
 close.onclick=cancel.onclick=exit;dialog.addEventListener('cancel',event=>{event.preventDefault();exit();});fields.allDay.onchange=dateFields;
 function show(info){
  current=info;error.textContent='';fieldset.disabled=false;heading.textContent=`${info.creating?'New':'Edit'} iCloud ${info.kind==='contacts'?'contact':'event'}`;notice.textContent=info.notice||'Changes save to Apple/iCloud and appear on your Apple devices.';
  const contact=info.kind==='contacts';for(const k of ['displayName','givenName','familyName','email','phone'])wraps[k].hidden=!contact;for(const k of ['title','details','location'])wraps[k].hidden=contact;
  fields.title.required=!contact;fields.displayName.required=contact;
  for(const k of Object.keys(fields))if(k!=='destination')fields[k].value=info.values?.[k]??'';
  fields.allDay.checked=!!info.values?.allDay;fields.startAt.value=localTime(info.values?.startAt);fields.endAt.value=localTime(info.values?.endAt);
  fields.destination.replaceChildren();wraps.destination.hidden=!info.creating;fields.destination.required=!!info.creating;
  const blank=node('option','','Choose a destination');blank.value='';fields.destination.append(blank);for(const target of info.targets??[]){const option=node('option','',target.name);option.value=target.ref;fields.destination.append(option);}if(info.targets?.length===1)fields.destination.value=info.targets[0].ref;
  dateFields();baseline=JSON.stringify(draft());save.disabled=!info.canEdit;save.textContent=info.creating?'Create in iCloud':'Save to iCloud';remove.hidden=info.creating||!info.canDelete;
  fieldset.disabled=!info.canEdit;dialog.showModal();(info.canEdit?(contact?fields.displayName:fields.title):cancel).focus();
 }
 async function mutate(operation){
  if(saving||!current)return;error.textContent='';if(operation!=='delete'&&!form.reportValidity())return;
  let changes;
  try{
   const data=draft(),before=JSON.parse(baseline);changes=current.creating?data:Object.fromEntries(Object.entries(data).filter(([k,v])=>v!==before[k]));
   if(!current.creating&&operation==='update'&&!Object.keys(changes).length){dialog.close();current=null;toast('No changes to save.');return;}
   if(current.kind==='events'&&Object.keys(changes).some(k=>['allDay','startDate','lastDate','startAt','endAt'].includes(k)))for(const k of ['allDay','startDate','lastDate','startAt','endAt'])if(Object.hasOwn(data,k))changes[k]=data[k];
  }catch{error.textContent='Choose valid dates and times.';return;}
  const snapshot=current,epoch=generation;saving=true;fieldset.disabled=true;save.disabled=cancel.disabled=remove.disabled=close.disabled=true;save.textContent='Saving…';
  try{
   const result=await api('/api/icloud/mutate',{method:'POST',body:JSON.stringify({ref:snapshot.creating?fields.destination.value:snapshot.ref,uid:snapshot.uid,etag:snapshot.etag,operation,requestId:snapshot.requestId,changes:operation==='delete'?undefined:changes})});
   if(epoch!==generation)return;if(result.saved!==true)throw new Error('iCloud did not confirm the change. Refresh before retrying.');dialog.close();current=null;toast(operation==='delete'?'Deleted from iCloud.':'Saved to iCloud.');await onSaved();
  }catch(e){if(epoch===generation)error.textContent=e.message;}
  finally{if(epoch===generation){saving=false;fieldset.disabled=false;save.disabled=!!current&&!current.canEdit;cancel.disabled=remove.disabled=close.disabled=false;save.textContent=current?.creating?'Create in iCloud':'Save to iCloud';}}
 }
 form.onsubmit=e=>{e.preventDefault();mutate(current?.creating?'create':'update');};
 remove.onclick=()=>{if(saving||!current)return;const title=current.values?.displayName||current.values?.title||'this record';if(window.confirm(`Delete “${title}” from iCloud${current.recurring?' and remove the entire recurring series':''}? This removes the source record from your Apple devices.`))mutate('delete');};
 return {
  get open(){return dialog.open||opening||saving;},
  async edit(record){if(opening||saving)return;opening=true;const epoch=generation;try{const info=await api('/api/icloud/edit-info',{method:'POST',body:JSON.stringify({ref:record.ref,uid:record.sourceUid})});if(epoch===generation)show({...info,requestId:crypto.randomUUID(),creating:false});}catch(e){if(epoch===generation)toast(e.message);}finally{opening=false;}},
  create(kind,targets){if(saving)return;if(!targets?.length){toast('Refresh iCloud to load a destination first.');return;}const start=new Date();start.setMinutes(0,0,0);start.setHours(start.getHours()+1);const end=new Date(start.getTime()+3600000);const date=new Date(start-start.getTimezoneOffset()*60000).toISOString().slice(0,10);show({kind,targets,creating:true,canEdit:true,canDelete:false,timeEditable:true,requestId:crypto.randomUUID(),values:{startAt:start.toISOString(),endAt:end.toISOString(),startDate:date,lastDate:date}});},
  lock(){generation++;saving=false;opening=false;current=null;dialog.close();for(const f of Object.values(fields))f.value='';error.textContent='';notice.textContent='';fieldset.disabled=false;save.disabled=cancel.disabled=remove.disabled=close.disabled=false;}
 };
}
