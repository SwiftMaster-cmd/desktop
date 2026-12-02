import { DevelopmentEngine } from './development-engine.mjs';
import { codexAccessError } from './codex-tools.mjs';

export function createOrchestrationTools(env, { engine = new DevelopmentEngine(env), accessError = codexAccessError } = {}) {
  const json = (res,status,value) => { res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'});res.end(JSON.stringify(value)); };
  const body = async req => {
    const chunks=[];let size=0;for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>300000)throw Object.assign(new Error('Orchestration request is too large.'),{status:413});chunks.push(bytes);}const text=Buffer.concat(chunks).toString('utf8');
    let data;try{data=JSON.parse(text);}catch{throw Object.assign(new Error('Send valid JSON.'),{status:400});}
    if(!data||typeof data!=='object'||Array.isArray(data))throw Object.assign(new Error('Send a JSON object.'),{status:400});return data;
  };
  const ready=engine.recover();
  const handler=async(req,res)=>{
    const url=new URL(req.url,'http://localhost');if(!url.pathname.startsWith('/local/orchestration/'))return false;
    const denied=accessError(req,env.TAILSCALE_OWNER??'');if(denied){json(res,403,{error:denied});return true;}
    try{
      await ready;
      if(url.pathname==='/local/orchestration/state'&&req.method==='GET')json(res,200,engine.snapshot());
      else if(url.pathname==='/local/orchestration/command'&&req.method==='POST')json(res,200,await engine.command(await body(req)));
      else if(url.pathname==='/local/orchestration/run'&&req.method==='POST'){
        const input=await body(req);if(Object.keys(input).some(k=>!['objectiveId','expectedVersion','requestId'].includes(k)))throw Object.assign(new Error('Unsupported execution fields.'),{status:400});
        json(res,200,{run:await engine.start(input)});
      }
      else if(url.pathname==='/local/orchestration/control'&&req.method==='POST'){
        const input=await body(req);if(Object.keys(input).some(k=>!['runId','action','expectedVersion','requestId','criterionId','evidence'].includes(k)))throw Object.assign(new Error('Unsupported run-control fields.'),{status:400});
        json(res,200,{run:await engine.control(input)});
      }
      else if(url.pathname==='/local/orchestration/history'&&req.method==='GET')json(res,200,engine.history(url.searchParams.get('runId')));
      else if(url.pathname==='/local/orchestration/estimate'&&req.method==='GET')json(res,200,{strategy:engine.snapshot().recommendations[url.searchParams.get('objectiveId')]??null});
      else json(res,404,{error:'Unknown orchestration action.'});
    }catch(e){if(!res.headersSent)json(res,e.status??503,{error:e.message});else res.end();}return true;
  };
  handler.engine=engine;handler.close=()=>engine.close();return handler;
}
