// Actual mounted editor and authenticated Context handler; disposable records only.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {heartbeatFixture} from './heartbeat-fixture.mjs';
import {mutateContext} from '../../src/living-context.mjs';
const project=resolve(process.argv[2]),port=Number(process.argv[3]),timeline=process.argv.includes('--timeline'),f=await heartbeatFixture();globalThis.fetch=f.fetch;
const {handleContext}=await import(pathToFileURL(resolve(project,'worker/living-context.mjs')));
let root={};for(const id of ['a','b'])root=mutateContext(root,{type:'create',id,record:{title:'Synthetic saved '+id,summary:'Original wording '+id,category:'preferences',knowledgeType:'inference',source:{type:'user-entry',reference:'synthetic:editor-save'}}},{uid:f.uid,now:'2026-12-04T11:00:00Z'}).root;f.db.get('user-context/'+f.uid).value=root;
const jwt='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s',calls=[],held=[];
const bootstrap=`import {mountContext} from './public/living-context.mjs';const api=async(path,options)=>{const r=await fetch(path,options?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options.body)}:undefined),data=await r.json();if(options)document.querySelector('#qa-status').textContent='Save response delivered.';if(!r.ok)throw Error(data.error);return data;};const ui=mountContext({api,toast:message=>document.querySelector('#qa-status').textContent=message,navigate(){},timeline:${timeline}});ui.setView('${timeline?'timeline':'context'}');new MutationObserver(()=>{const d=document.querySelector('dialog[aria-label="Context record"]');if(d?.open&&d.querySelector('form')&&!d.querySelector('#qa-release')){const b=document.createElement('button');b.id='qa-release';b.type='button';b.textContent='Release saved response';b.onclick=async()=>{await fetch('/qa/release',{method:'POST'});};d.append(b);}}).observe(document.body,{childList:true,subtree:true});`;
const bundle=(await build({stdin:{contents:bootstrap,resolveDir:project},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'})).outputFiles[0].text;
const html='<!doctype html><html lang="en" data-theme="dark" data-accent="forest"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Context save synthetic QA</title><link rel="stylesheet" href="/style.css"><body><header style="padding:16px">Synthetic native editor · no personal records or models<p id="qa-status" role="status"></p></header><main style="max-width:1100px;margin:auto;padding:20px 16px"><section id="'+(timeline?'timeline-screen':'context-screen')+'"></section></main><script type="module" src="/app.mjs"></script></body></html>';
http.createServer(async(req,res)=>{try{const url=new URL(req.url,'https://synthetic.test'),json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 if(url.pathname==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end(html);
 if(url.pathname==='/app.mjs')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(bundle);
 if(url.pathname==='/style.css')return res.writeHead(200,{'Content-Type':'text/css'}).end(await readFile(resolve(project,'public/style.css')));
 if(url.pathname==='/qa/state'){const root=f.db.get('user-context/'+f.uid).value;return json({calls,held:held.length,providerCalls:f.providerCalls,sourceWrites:f.calls.filter(c=>c.path.startsWith('user-')&&c.method!=='GET').length,records:Object.fromEntries(Object.entries(root.records).map(([id,r])=>[id,{version:r.version,summary:r.summary}]))});}
 if(url.pathname==='/qa/release'){for(const done of held.splice(0))done();return json({released:true});}
 if(url.pathname==='/api/intelligence')return json({mode:'reflect',effectiveMode:'reflect',sections:[]});
 if(url.pathname==='/api/context'){let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):null,action=body?.action??url.searchParams.get('action');calls.push({method:req.method,action,args:body?.args??JSON.parse(url.searchParams.get('args')??'{}')});const response=await handleContext(new Request(url,{method:req.method,headers:{Authorization:'Bearer '+jwt,'oai-authenticated-user-id':'synthetic-caller',...(req.method==='POST'?{Origin:url.origin,'Content-Type':'application/json'}:{})},...(req.method==='POST'?{body:raw}:{})}),f.env),data=await response.json();if(req.method==='POST')await new Promise(done=>held.push(done));return json(data,response.status);}
 res.writeHead(404).end();
 }catch{res.writeHead(500).end('Synthetic editor fixture failed.');}}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
