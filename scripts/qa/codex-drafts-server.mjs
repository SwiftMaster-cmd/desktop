import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
// Disposable HTTP delivery fixture for the real Codex controller. No native process or provider.
const project=resolve(process.argv[2]??'.'),port=Number(process.argv[3]??9091),requests=[],sessions=['a','b'].map(id=>({id,title:'Synthetic conversation '+id,mode:'read-only',cwd:'/synthetic'})),clients=new Set();
let held=[],turns=0;
const json=(res,value)=>{res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
const html='<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Codex draft QA</title><link rel="stylesheet" href="/public/style.css"></head><body><header style="padding:12px">Disposable Codex draft fixture · no provider calls <button id="leave">Leave Codex</button> <button id="return">Return to Codex</button> <button id="confirm">Confirm held send</button> <button id="lock">Lock chat</button></header><main style="height:80dvh;display:flex;padding:16px;box-sizing:border-box"><section id="codex-screen"></section></main><script type="module">import {mountCodexChat} from "/public/codex-chat.mjs";const ui=mountCodexChat({navigate:view=>ui.setView(view)});ui.setView("codex");document.querySelector("#leave").onclick=()=>ui.setView("claude");document.querySelector("#return").onclick=()=>ui.setView("codex");document.querySelector("#lock").onclick=()=>ui.lock();document.querySelector("#confirm").onclick=()=>fetch("/qa/confirm",{method:"POST"});</script></body></html>';
createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://127.0.0.1:'+port);
 if(url.pathname==='/')return res.end(html);
 if(url.pathname==='/qa/state')return json(res,{syntheticOnly:true,requests,turns,held:held.length,providerCalls:0,sourceWrites:0});
 if(url.pathname==='/qa/confirm'){for(const reply of held.splice(0))reply();return json(res,{confirmed:true});}
 if(url.pathname.startsWith('/local/codex/')){
  const chunks=[];if(req.method==='POST')for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks)):undefined;requests.push({method:req.method,path:url.pathname,query:url.search,...(body?{body}:{})});
  if(url.pathname==='/local/codex/status')return json(res,{signedIn:true,models:[],defaultCwd:'/synthetic'});
  if(url.pathname==='/local/codex/sessions')return json(res,{sessions});
  if(url.pathname==='/local/codex/thread'){const id=url.searchParams.get('id');return json(res,{session:{id,mode:'read-only'},turns:[{id:'saved_'+id,status:'completed',items:[{id:'reply_'+id,type:'agentMessage',text:'Saved synthetic reply for '+id,turnId:'saved_'+id}]}],running:null,pending:[],nextCursor:null});}
  if(url.pathname==='/local/codex/threads'){const session={id:'created_'+sessions.length,title:'Created synthetic conversation',mode:body.mode};sessions.push(session);return json(res,{session});}
  if(url.pathname==='/local/codex/turn'){turns++;held.push(()=>json(res,{turn:{id:'synthetic_turn_'+turns,status:'completed'}}));return;}
  if(url.pathname==='/local/codex/events'){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});res.write(': synthetic connected\n\n');clients.add(res);res.on('close',()=>clients.delete(res));return;}
  res.writeHead(405);return res.end();
 }
 if(/^\/(public|src)\/[a-z0-9-]+\.(mjs|css)$/.test(url.pathname)){res.writeHead(200,{'content-type':url.pathname.endsWith('.css')?'text/css':'text/javascript'});return res.end(await readFile(project+url.pathname));}
 res.writeHead(404);res.end();
}catch{res.writeHead(500);res.end('Synthetic fixture error.');}}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
