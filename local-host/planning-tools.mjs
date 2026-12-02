import {PlanningRoom} from './planning-room.mjs';
export function createPlanningTools(env,{accessError,room=new PlanningRoom(env)}={}){
 const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'});res.end(JSON.stringify(value));};
 const body=async req=>{let size=0,text='';for await(const c of req){size+=Buffer.byteLength(c);if(size>120000)throw Object.assign(Error('Planning request is too large.'),{status:413});text+=c;}let value;try{value=JSON.parse(text);}catch{throw Object.assign(Error('Send valid JSON.'),{status:400});}if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(Error('Send a JSON object.'),{status:400});return value;};
 const handler=async(req,res)=>{
  const url=new URL(req.url,'http://localhost');if(!url.pathname.startsWith('/local/planning/'))return false;
  const denied=accessError?.(req,env.TAILSCALE_OWNER??'')??(accessError?null:'Planning access is not configured.');if(denied){json(res,403,{error:denied});return true;}
  try{
   const path=url.pathname;
   if(path==='/local/planning/rooms'&&req.method==='GET')json(res,200,{rooms:await room.list()});
   else if(path==='/local/planning/rooms'&&req.method==='POST'){const input=await body(req);if(Object.keys(input).length)throw Object.assign(Error('New planning chats do not accept provider settings.'),{status:400});json(res,200,{room:await room.create()});}
   else if(path==='/local/planning/room'&&req.method==='GET')json(res,200,{room:await room.get(url.searchParams.get('id'))});
   else if(path==='/local/planning/round'&&req.method==='POST')json(res,200,{room:await room.submit(await body(req))});
   else if(path==='/local/planning/stop'&&req.method==='POST'){const input=await body(req);json(res,200,await room.stop(input.roomId,input.roundId));}
   else if(path==='/local/planning/events'&&req.method==='GET'){
    const id=url.searchParams.get('id');await room.get(id);res.writeHead(200,{'content-type':'text/event-stream','cache-control':'private, no-store','x-accel-buffering':'no',connection:'keep-alive'});
    const send=value=>{if(res.destroyed||res.writableEnded)return;if(res.writableLength>1000000){res.end();return;}res.write('data: '+JSON.stringify(value)+'\n\n');};
    const receive=event=>{if(event.roomId===id)send(event);};room.on('event',receive);send({roomId:id,type:'snapshot',room:await room.get(id)});
    const ping=setInterval(()=>{if(!res.destroyed&&!res.writableEnded)res.write(': keepalive\n\n');},20000);ping.unref();res.on('close',()=>{clearInterval(ping);room.off('event',receive);});
   }else json(res,404,{error:'Unknown planning action.'});
  }catch(e){if(!res.headersSent)json(res,e.status??503,{error:e.status?e.message:'Planning is unavailable. Existing conversations were left intact.'});else res.end();}
  return true;
 };
 handler.close=()=>room.close();return handler;
}
