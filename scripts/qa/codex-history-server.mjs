import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
// Disposable frontend delivery fixture. No native model process, personal records or paid provider.
const project=resolve(process.argv[2]??'.'),port=Number(process.argv[3]??9055),session={id:'synthetic_thread',title:'Synthetic history race',mode:'read-only',cwd:'/synthetic'},clients=new Set(),requests=[];
let hold=false,held=[],revision=0;
const row=()=>({id:'synthetic_reply',type:'agentMessage',turnId:'synthetic_turn',text:revision?'Latest live reply — preserve this streamed message.':'Original saved reply — this history snapshot is older.'});
const snapshot=()=>({session,turns:[{id:'synthetic_turn',status:'completed',items:[row()]}],nextCursor:'synthetic_older',running:null,pending:[]});
const emit=event=>{for(const res of clients)res.write('data: '+JSON.stringify({threadId:session.id,...event})+'\n\n');};
const json=(res,value)=>{res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const html='<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Codex history delivery QA</title><link rel="stylesheet" href="/public/style.css"></head><body><header style="padding:12px">Synthetic delivery only · no model calls <button id="qa-hold">Hold next history</button> <button id="qa-live">Stream newer reply</button> <button id="qa-release">Release old history</button><p id="qa-status" role="status"></p></header><main style="height:80dvh;display:flex;padding:16px;box-sizing:border-box"><section id="codex-screen"></section></main><script type="module">import {mountCodexChat} from "/public/codex-chat.mjs";const ui=mountCodexChat({navigate(){},toast(){}});ui.setView("codex");for(const action of ["hold","live","release"])document.querySelector("#qa-"+action).onclick=async()=>{const r=await fetch("/qa/"+action,{method:"POST"});document.querySelector("#qa-status").textContent=(await r.json()).message;};</script></body></html>';
createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://127.0.0.1:'+port);
 if(url.pathname==='/')return res.end(html);
 if(url.pathname==='/qa/hold'){hold=true;return json(res,{message:'Next history snapshot will be held.'});}
 if(url.pathname==='/qa/live'){revision++;emit({type:'item',item:row()});emit({type:'notice',message:'Latest live status — keep this notice.'});return json(res,{message:'New reply and status streamed.'});}
 if(url.pathname==='/qa/release'){for(const send of held.splice(0))send();return json(res,{message:'Old history response released.'});}
 if(url.pathname==='/qa/state')return json(res,{requests,held:held.length,providerCalls:0,sourceWrites:0,revision});
 if(url.pathname.startsWith('/local/codex/')){
  requests.push({method:req.method,path:url.pathname,query:url.search});
  if(url.pathname==='/local/codex/status')return json(res,{signedIn:true,models:[],defaultCwd:'/synthetic'});
  if(url.pathname==='/local/codex/sessions')return json(res,{sessions:[session]});
  if(url.pathname==='/local/codex/thread'){const value=snapshot();if(hold){hold=false;held.push(()=>json(res,value));return;}return json(res,value);}
  if(url.pathname==='/local/codex/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});res.write(': synthetic connected\n\n');clients.add(res);res.on('close',()=>clients.delete(res));return;}
  res.writeHead(405);return res.end();
 }
 if(/^\/(public|src)\/[a-z0-9-]+\.(mjs|css)$/.test(url.pathname)){res.writeHead(200,{'Content-Type':url.pathname.endsWith('.css')?'text/css':'text/javascript'});return res.end(await readFile(project+url.pathname));}
 res.writeHead(404);res.end();
}catch{res.writeHead(500);res.end('Synthetic fixture error.');}}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
