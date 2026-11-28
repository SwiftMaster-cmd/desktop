import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {heartbeatFixture} from './heartbeat-fixture.mjs';
import {emptyHeartbeat} from '../../src/intelligence-heartbeat.mjs';
import {mutateCognitive} from '../../src/cognitive-operations.mjs';
import {handleHeartbeat} from '../../worker/intelligence-heartbeat.mjs';
import {tools} from '../../worker/desktop.mjs';
const project=resolve(process.argv[2]??'.'),port=Number(process.argv[3]??8968),f=await heartbeatFixture();globalThis.fetch=f.fetch;const root=emptyHeartbeat();
if(!process.argv.includes('--recall')){
root.runs=[{id:'synthetic-recall-receipt',status:'complete',startedAt:'2026-11-27T12:00:00Z',finishedAt:'2026-11-27T12:01:00Z',sourceReferences:['notes:synthetic-source'],sourceVersions:{'notes:synthetic-source':2},outputIds:['synthetic-output']}];
mutateCognitive(root,'link_cognitive_operation_receipt',{operationId:'recall',expectedVersion:1,receiptId:'synthetic-recall-receipt',sourceReferences:['notes:synthetic-source'],outputIds:['synthetic-output'],validationStatus:'passed',checks:[{id:'traceability',passed:true},{id:'contract',passed:true}]});
}
await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));let failNext=false;
if(process.argv.includes('--recall')){
 await f.env.BUCKET.put('user-foundations/'+f.uid+'.json',JSON.stringify({format:'desktop-foundations',schemaVersion:1,entries:{grooming:{id:'grooming',title:'Synthetic morning grooming ritual',text:'I shave each morning, use a sensitive-skin moisturizer and prefer Example Blue as my everyday fragrance. My razor model is unknown.',currentInterpretation:'',tags:['grooming','products','morning'],version:3,status:'current',reviewStatus:'needs-review',updatedAt:'2026-11-25T12:00:00Z'}},revisions:{}}));
 f.db.set('user-desktops/'+f.uid+'/items',{value:{product:{id:'product',kind:'note',title:'Synthetic skin product preferences',content:'Example Sensitive is my preferred moisturizer.',version:2,updatedAt:'2026-11-26T12:00:00Z'}},etag:'notes'});
}
const token='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s';
const html='<!doctype html><html data-theme="dark" data-accent="forest"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cognitive registry synthetic QA</title><link rel="stylesheet" href="/public/style.css"></head><body><header style="padding:16px">Synthetic registry QA · no personal records or provider calls</header><main id="cognitive-screen"></main><p id="message" role="status"></p><footer style="padding:16px"><button id="fail-next">Simulate failed next read</button></footer><script type="module">import {mountCognitiveOperations} from "/public/cognitive-operations.mjs";const api=async(path,options={})=>{const r=await fetch(path,{...options,headers:{"Content-Type":"application/json"},body:options.body?JSON.stringify(options.body):undefined});const v=await r.json();if(!r.ok)throw Error(v.error);return v;};mountCognitiveOperations({api,toast:text=>document.querySelector("#message").textContent=text,navigate:view=>document.querySelector("#message").textContent="Navigate to "+view}).setView("cognitive");document.querySelector("#fail-next").onclick=()=>fetch("/qa/fail",{method:"POST"});</script></body></html>';
http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1:'+port);if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;}if(url.pathname==='/qa/fail'){failNext=true;res.writeHead(204);res.end();return;}if(url.pathname==='/api/intelligence-heartbeat'){
 if(failNext&&req.method==='GET'){failNext=false;res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Synthetic registry read unavailable. Previous content retained.'}));return;}
 let body='';for await(const c of req)body+=c;const request=new Request(url,{method:req.method,headers:{origin:url.origin,Authorization:'Bearer '+token,'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},...(req.method==='GET'?{}:{body})});const response=await handleHeartbeat(request,f.env,tools);res.writeHead(response.status,{'Content-Type':'application/json'});res.end(await response.text());return;}
 if(/^\/(public|src)\/[a-z0-9-]+\.(mjs|css)$/.test(url.pathname)){res.writeHead(200,{'Content-Type':url.pathname.endsWith('css')?'text/css':'text/javascript'});res.end(await readFile(project+url.pathname));return;}res.writeHead(404);res.end();}catch{res.writeHead(500);res.end('Synthetic fixture failed.');}}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
