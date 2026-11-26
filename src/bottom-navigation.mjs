export const bottomNavigationKey='desktop.bottom-tools.v1';
export const maxBottomTools=3;
// This is a new preference: sidebar pins and the old hardcoded Notes/Plan tabs
// are deliberately not migrated into the user's mobile shortcuts.
export function normalizeBottomTools(value,allowed){
 const valid=new Set(allowed);
 const input=Array.isArray(value)?value:['settings'];
 return [...new Set(input.filter(v=>typeof v==='string'&&v!=='home'&&v!=='tools'&&valid.has(v)))].slice(0,maxBottomTools);
}
export function moveBottomTool(items,view,offset){
 const next=[...items],index=next.indexOf(view),target=index+offset;
 if(index<0||![-1,1].includes(offset)||target<0||target>=next.length)return next;
 [next[index],next[target]]=[next[target],next[index]];return next;
}
export function activeBottomTool(view,pins,noteViews=[]){
 if(['home','tools'].includes(view)||pins.includes(view))return view;
 if(noteViews.includes(view)&&pins.includes('notes'))return 'notes';
 return 'tools';
}
