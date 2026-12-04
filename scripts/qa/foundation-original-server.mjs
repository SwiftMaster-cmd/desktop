// Actual mounted Foundations UI and authenticated HTTP reader; disposable synthetic archive only.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {heartbeatFixture} from './heartbeat-fixture.mjs';
import {applyFoundationUpdate} from '../../src/foundations.mjs';
const project=resolve(process.argv[2]??'.'),port=Number(process.argv[3]??9077),f=await heartbeatFixture();globalThis.fetch=f.fetch;
const {handleFoundations}=await import(pathToFileURL(resolve(project,'worker/foundations.mjs')));
let root=applyFoundationUpdate({},'principle',{section:'principles',title:'Synthetic saved principle',text:'List snapshot wording.'});root=applyFoundationUpdate(root,'principle',{version:1,text:'List snapshot wording.'});
root=applyFoundationUpdate(root,'other',{section:'principles',title:'Synthetic second principle',text:'Separate original wording.'});
const archiveKey='user-foundations/'+f.uid+'.json';await f.env.BUCKET.put(archiveKey,JSON.stringify(root));
const jwt='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s',headers={Authorization:'Bearer '+jwt,'oai-authenticated-user-id':'synthetic-caller'},calls=[];
let fail=false,hold=false,release=null,syntheticCorrections=0;
const original=await readFile(resolve(project,'public/index.html'),'utf8'),start=original.indexOf('<section id="foundations-screen"'),section=original.slice(start,original.indexOf('</section>',start)+10).replace(' hidden>','>');
const bootstrap=`import {mountFoundations} from './public/foundations.mjs';const ui=mountFoundations({api:async(path,options)=>{if(options)throw Error('Read-only synthetic QA');const r=await fetch(path),data=await r.json();if(!r.ok)throw Error(data.error);return data;},toast:m=>document.querySelector('#qa-status').textContent=m,navigate(){},getNotes:()=>[],openNote(){},openContact(){}});ui.setView('foundations');for(const name of ['change','fail','hold','release'])document.querySelector('#qa-'+name).onclick=async()=>{await fetch('/qa/'+name,{method:'POST'});document.querySelector('#qa-status').textContent='Synthetic '+name+' applied.';};document.querySelector('#qa-leave').onclick=()=>{ui.setView('context');document.querySelector('#qa-status').textContent='Left Foundations.';};`;
const bundle=(await build({stdin:{contents:bootstrap,resolveDir:project},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'})).outputFiles[0].text;
const html='<!doctype html><html lang="en" data-theme="dark" data-accent="forest"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic Foundation originals</title><link rel="stylesheet" href="/style.css"><body><header style="padding:16px">Synthetic originals · no personal data or AI <button id="qa-change">Change current original</button> <button id="qa-fail">Fail next original read</button> <button id="qa-hold">Hold next original read</button> <button id="qa-release">Release original read</button> <button id="qa-leave">Leave Foundations</button><p id="qa-status" role="status"></p></header><main style="max-width:1100px;margin:auto;padding:16px">'+section+'</main><script type="module" src="/app.mjs"></script></body></html>';
http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://127.0.0.1:'+port),json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 if(url.pathname==='/')return res.end(html);if(url.pathname==='/app.mjs'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(bundle);}if(url.pathname==='/style.css'){res.writeHead(200,{'Content-Type':'text/css'});return res.end(await readFile(resolve(project,'public/style.css')));}
 if(url.pathname==='/qa/change'){root=applyFoundationUpdate(root,'principle',{version:root.entries.principle.version,title:'Synthetic current principle',text:'<script>Current original wording</script> '+('A long saved interpretation stays readable. '.repeat(18)),pinned:true});syntheticCorrections++;await f.env.BUCKET.put(archiveKey,JSON.stringify(root));return json({ok:true});}
 if(url.pathname==='/qa/fail'){fail=true;return json({ok:true});}if(url.pathname==='/qa/hold'){hold=true;return json({ok:true});}if(url.pathname==='/qa/release'){release?.();release=null;return json({ok:true});}
 if(url.pathname==='/qa/state')return json({calls,syntheticCorrections,providerCalls:f.providerCalls,applicationSourceWrites:calls.filter(c=>c.method!=='GET').length});
 if(url.pathname==='/api/contacts')return json({contacts:[]});
 if(url.pathname.startsWith('/api/foundations')){calls.push({path:url.pathname,method:req.method});if(req.method!=='GET')return json({error:'Fixture reads only'},405);const point=/^\/api\/foundations\/[A-Za-z0-9_-]+$/.test(url.pathname);if(point&&fail){fail=false;return json({error:'Synthetic current original unavailable'},503);}const response=await handleFoundations(new Request(url,{headers}),f.env),data=await response.json();if(point&&hold){hold=false;await new Promise(resolve=>release=resolve);}return json(data,response.status);}
 res.writeHead(404);res.end();
}catch{res.writeHead(500);res.end('Synthetic fixture error');}}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
