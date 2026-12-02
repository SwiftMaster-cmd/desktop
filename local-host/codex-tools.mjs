import {CodexRuntime} from './codex-runtime.mjs';
const loopback=ip=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip);
export function codexAccessError(req,owner){
 if(req.headers['cf-ray']||req.headers['cf-connecting-ip'])return 'Codex is available only on the laptop or your private Tailscale address.';
 if(!loopback(req.socket.remoteAddress))return 'Local access only.';
 if(req.headers['x-forwarded-for']){if(!owner||String(req.headers['tailscale-user-login']??'').toLowerCase()!==owner.toLowerCase())return 'Only the owner’s Tailscale login can use Codex.';}
 try{const hostname=new URL('http://'+(req.headers['x-forwarded-host']??req.headers.host)).hostname;if(!['localhost','127.0.0.1','[::1]'].includes(hostname)&&!(req.headers['x-forwarded-for']&&hostname.endsWith('.ts.net')))return 'Use localhost or the private Tailscale hostname.';}catch{return 'Invalid local host.';}
 if(req.method!=='GET'){try{const origin=new URL(req.headers.origin),host=req.headers['x-forwarded-host']??req.headers.host;if(origin.host!==host||!['https:','http:'].includes(origin.protocol)||origin.username||origin.password)return 'Cross-site request rejected.';}catch{return 'Cross-site request rejected.';}}
 return null;
}
export function createCodexTools(env,{runtime=new CodexRuntime({dataDir:env.DATA_DIR,cwd:process.cwd(),binary:env.CODEX_BIN})}={}){
 const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'});res.end(JSON.stringify(value));};
 const body=async req=>{let size=0,text='';for await(const c of req){size+=Buffer.byteLength(c);if(size>100000)throw Object.assign(new Error('Codex request is too large.'),{status:413});text+=c;}let data;try{data=JSON.parse(text);}catch{throw Object.assign(new Error('Send valid JSON.'),{status:400});}if(!data||typeof data!=='object'||Array.isArray(data))throw Object.assign(new Error('Send a JSON object.'),{status:400});return data;};
 const handler=async(req,res)=>{
  const url=new URL(req.url,'http://localhost');if(url.pathname!=='/local/codex'&&!url.pathname.startsWith('/local/codex/'))return false;
  const denied=codexAccessError(req,env.TAILSCALE_OWNER??'');if(denied){json(res,403,{error:denied});return true;}
  try{
   const p=url.pathname;
   if(p==='/local/codex/status'&&req.method==='GET')json(res,200,await runtime.status());
   else if(p==='/local/codex/sessions'&&req.method==='GET')json(res,200,{sessions:(await runtime.index()).map(s=>({...s,running:runtime.active.has(s.id)}))});
   else if(p==='/local/codex/threads'&&req.method==='POST')json(res,200,{session:await runtime.create(await body(req))});
   else if(p==='/local/codex/thread'&&req.method==='GET')json(res,200,await runtime.history(url.searchParams.get('id'),url.searchParams.get('cursor')));
   else if(p==='/local/codex/turn'&&req.method==='POST')json(res,200,await runtime.turn(await body(req)));
   else if(p==='/local/codex/stop'&&req.method==='POST')json(res,200,await runtime.interrupt((await body(req)).threadId));
   else if(p==='/local/codex/answer'&&req.method==='POST')json(res,200,await runtime.answer(await body(req)));
   else if(p==='/local/codex/events'&&req.method==='GET'){
    const id=url.searchParams.get('id');await runtime.load(id);res.writeHead(200,{'content-type':'text/event-stream','cache-control':'private, no-store','x-accel-buffering':'no',connection:'keep-alive'});
    const send=value=>{if(res.destroyed||res.writableEnded)return;if(res.writableLength>1000000){res.end();return;}res.write('data: '+JSON.stringify(value)+'\n\n');};
    const event=value=>{if(value.threadId===id)send(value);};runtime.on('event',event);send({type:'connected',threadId:id});for(const {rpcId,...request}of runtime.pending.values())if(request.threadId===id)send({type:'approval',threadId:id,request});
    const ping=setInterval(()=>{if(!res.destroyed)res.write(': keepalive\n\n');},20000);ping.unref();res.on('close',()=>{clearInterval(ping);runtime.off('event',event);});
   }else json(res,404,{error:'Unknown Codex action.'});
  }catch(e){if(!res.headersSent)json(res,e.status??503,{error:e.status?e.message:'Codex is unavailable. Check that it is installed and signed in on the laptop.'});else res.end();}
  return true;
 };
 handler.close=()=>runtime.close();return handler;
}
