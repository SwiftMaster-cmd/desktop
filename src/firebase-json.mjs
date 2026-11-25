// Firebase REST serializes dense integer-keyed maps as arrays with null gaps.
// Keep record/version dictionaries as objects, while leaving real value arrays intact.
export function keyedMap(value){return Object.fromEntries(Object.entries(value??{}).filter(([,entry])=>entry!==null&&entry!==undefined));}
export function normalizeArchive(value){const root={...(value??{})};for(const key of ['records','insights','changes','operations'])if(root[key])root[key]=keyedMap(root[key]);if(root.revisions){root.revisions=keyedMap(root.revisions);for(const id of Object.keys(root.revisions))root.revisions[id]=keyedMap(root.revisions[id]);}return root;}
