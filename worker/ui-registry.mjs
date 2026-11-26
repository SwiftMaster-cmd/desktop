import {getUIRegistry} from '../src/ui-registry.mjs';

// Technical code inventory only; the existing private Site audience protects this route.
export function handleUIRegistry(request, tools) {
 const headers={'Cache-Control':'private, no-store'};
 if(request.method!=='GET')return Response.json({error:'Method not allowed.'},{status:405,headers:{...headers,Allow:'GET'}});
 try {
  const params=new URL(request.url).searchParams;
  if([...params.keys()].some(key=>key!=='pageId')||params.getAll('pageId').length>1)
   return Response.json({error:'Use only one optional registered pageId.'},{status:400,headers});
  return Response.json(getUIRegistry(tools,params.has('pageId')?{pageId:params.get('pageId')}:{}),{headers});
 }catch(error){return Response.json({error:error.status===400?error.message:'UI registry unavailable.'},{status:error.status===400?400:500,headers});}
}
