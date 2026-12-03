// Real dashboard algorithm/controller with synthetic, in-memory source versions only.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const project=resolve(process.argv[2]??'.'),port=Number(process.argv[3]??9025);
const {intelligenceDashboard}=await import(pathToFileURL(resolve(project,'src/intelligence.mjs')));
const reference='livingContext:synthetic-priority';
let scenario='unknown';
function dashboard(){
  const now=new Date().toISOString(),recorded=scenario==='unknown'?null:1,current=scenario==='unknown'?null:scenario==='changed'?2:1;
  const insight={id:'synthetic-version-perspective',version:1,title:'Synthetic source-backed perspective',summary:'This optional inference requires verifiable source versions before presentation.',reasoning:'Synthetic evidence for testing the existing freshness gate.',category:'current_state',knowledge_type:'inference',review_status:'unconfirmed',status:'active',confidence:'low',priority:'medium',source_record_ids:[reference],source_versions:{[reference]:recorded},created_at:now,updated_at:now,synthesized_at:now};
  return intelligenceDashboard({mode:'reflect',context_sequence:1,last_successful_refresh:now,insights:{[insight.id]:insight}},{contextSequence:1,now,sourceVersions:scenario==='missing'?{}:{[reference]:current}});
}
const html=`<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Insight version synthetic QA</title><link rel="stylesheet" href="/public/style.css"><style>body{padding:16px;overflow:auto}header{margin-bottom:20px}.qa-controls{display:flex;gap:8px;flex-wrap:wrap}#qa-evidence{overflow-wrap:anywhere}button{max-width:100%}</style></head><body><header><h1>Source version QA</h1><p>Synthetic data · no personal records or provider calls.</p><div class="qa-controls"><button id="qa-unknown" class="button secondary">Unknown versions</button><button id="qa-valid" class="button secondary">Matching verified versions</button><button id="qa-changed" class="button secondary">Changed source</button><button id="qa-missing" class="button secondary">Missing source</button></div><p id="qa-evidence" role="status"></p></header><main id="intelligence"><section id="records"></section></main><script type="module">
import {mountIntelligence} from '/public/intelligence.mjs';
const api=async path=>{const r=await fetch(path);if(!r.ok)throw Error('Synthetic fixture supports read-only dashboard QA.');const data=await r.json();document.querySelector('#qa-evidence').textContent='Affected evidence: '+(data.outdatedInsights.flatMap(row=>row.affectedRecords.map(source=>source.reference+' · '+source.status)).join('; ')||'none')+' · No source or insight writes.';return data;};
const ui=mountIntelligence({root:document.querySelector('#intelligence'),recordsPanel:document.querySelector('#records'),api,toast(){},onRecords(){}});ui.setActive(true);
for(const mode of ['unknown','valid','changed','missing'])document.querySelector('#qa-'+mode).onclick=async()=>{await fetch('/qa/'+mode,{method:'POST'});ui.lock();ui.setActive(true);};
</script></body></html>`;
http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://127.0.0.1:'+port);
    if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(html);return;}
    if(req.method==='POST'&&/^\/qa\/(unknown|valid|changed|missing)$/.test(url.pathname)){scenario=url.pathname.split('/').at(-1);res.writeHead(204);res.end();return;}
    if(req.method==='GET'&&url.pathname==='/api/intelligence'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(dashboard()));return;}
    if(req.method==='GET'&&/^\/(public|src)\/[a-z-]+\.(mjs|css)$/.test(url.pathname)){const bytes=await readFile(resolve(project,'.'+url.pathname));res.writeHead(200,{'Content-Type':url.pathname.endsWith('.css')?'text/css':'text/javascript','Cache-Control':'no-store'});res.end(bytes);return;}
    res.writeHead(404);res.end();
  }catch{res.writeHead(500);res.end('Synthetic fixture unavailable.');}
}).listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
