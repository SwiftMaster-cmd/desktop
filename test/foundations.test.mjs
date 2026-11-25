import test from 'node:test';import assert from 'node:assert/strict';
import {prepareFoundationImport,applyFoundationImport,applyFoundationUpdate,foundationList} from '../src/foundations.mjs';
import {writeFoundation,readFoundations,callFoundations,handleFoundations} from '../worker/foundations.mjs';
const doc={schemaVersion:1,tool:{id:'foundations',name:'Foundations'},curatedAt:'2026-11-24',provenance:{source:'Test synthesis',verification:'Historical quotes and dates are unverified.'},principles:[{id:'sample',title:'A sample principle',insight:'Keep the original insight.',practice:'Practice with care.'}],personalQuotes:[{date:'2025-02-01',text:'Exact “sample” wording.',theme:'Learning',verification:'unverified recap'}],internalTensions:[{left:'Connection',right:'Independence'}],relationshipFramework:[{step:'Observe',description:'Notice patterns.'},{step:'Appreciate',description:'Recognize the good.'}],practices:[{id:'example',name:'Daily reflection',purpose:'Revisit the day.'}],evolution:[{period:'2025-02 to 2025-03',theme:'Growth',summary:'A developing perspective.'}],realizations:[{id:'new',title:'A realization',insight:'Something I noticed.'}],openQuestions:['What can change?']};
const uid='owner-a',token={user_id:uid,id_token:'sample-token'};
function bucket(){const records=new Map();let sequence=0,conflict=false;return {records,set conflict(v){conflict=v;},async get(k){const item=records.get(k);return item?{etag:item.etag,json:async()=>JSON.parse(item.value)}:null;},async put(k,value,options={}){const current=records.get(k);if(conflict){conflict=false;return null;}if(options.onlyIf?.etagMatches&&options.onlyIf.etagMatches!==current?.etag)return null;if(options.onlyIf instanceof Headers&&options.onlyIf.get('If-None-Match')==='*'&&current)return null;const etag='v'+ ++sequence;records.set(k,{value,etag});return {etag};},async list({prefix}){return {objects:[...records.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key})),truncated:false};}};}
test('Foundation import preserves all sections, exact provenance, dates, original payload and initial revisions',async()=>{
 const original=structuredClone(doc),prepared=await prepareFoundationImport(doc);assert.equal(prepared.entries.length,9);assert.deepEqual(doc,original);
 const {root,imported}=applyFoundationImport({},prepared);assert.equal(imported,9);assert.deepEqual(root.source.originalDocument,doc);
 const quote=Object.values(root.entries).find(r=>r.section==='personalQuotes');assert.equal(quote.text,'Exact “sample” wording.');assert.equal(quote.originalDate,'2025-02-01');assert.equal(quote.sourceVerification,'unverified recap');assert.equal(quote.reviewStatus,'needs-review');assert.deepEqual(quote.sourcePayload,doc.personalQuotes[0]);assert.deepEqual(root.revisions[quote.id][1],quote);
 const framework=foundationList(root,{section:'relationshipFramework'}).entries;assert.deepEqual(framework.map(r=>r.title),['Observe','Appreciate']);
 const changed=applyFoundationUpdate(root,'principles_sample',{version:1,currentInterpretation:'A later interpretation.'},{actor:'browser'});const again=applyFoundationImport(changed,prepared);assert.equal(again.imported,0);assert.equal(again.skipped,9);assert.equal(again.root.entries.principles_sample.version,2);assert.equal(again.root.revisions.principles_sample[1].currentInterpretation,'');
});
test('Only explicit browser review can confirm understanding; subsequent personal edits require review again',async()=>{
 const {root}=applyFoundationImport({},await prepareFoundationImport(doc));
 let next=applyFoundationUpdate(root,'principles_sample',{version:1,confirmMeaning:true},{actor:'assistant'});assert.equal(next.entries.principles_sample.reviewStatus,'needs-review');
 next=applyFoundationUpdate(next,'principles_sample',{version:2,confirmMeaning:true},{actor:'browser'});assert.equal(next.entries.principles_sample.reviewStatus,'reviewed');
 next=applyFoundationUpdate(next,'principles_sample',{version:3,pinned:true},{actor:'assistant'});assert.equal(next.entries.principles_sample.reviewStatus,'reviewed');
 next=applyFoundationUpdate(next,'principles_sample',{version:4,currentInterpretation:'A proposed revision.',confirmMeaning:true,reviewStatus:'reviewed'},{actor:'assistant'});assert.equal(next.entries.principles_sample.reviewStatus,'needs-review');assert.equal(next.entries.principles_sample.sourceVerification,root.entries.principles_sample.sourceVerification);
 assert.equal(next.revisions.principles_sample[1].text,'Keep the original insight.');assert.equal(Object.keys(next.revisions.principles_sample).length,5);assert.throws(()=>applyFoundationUpdate(next,'principles_sample',{version:1,text:'stale'}),e=>e.status===409);
});
test('Account scopes, conditional writes and stable create IDs prevent cross-account reads, lost edits and duplicates',async()=>{
 const env={BUCKET:bucket()},input={requestId:'request-identifier-one',section:'principles',title:'My foundation'};
 const created=await writeFoundation(env,uid,input,{actor:'assistant',token});assert.equal(created.record.origin,'assistant-proposed');assert.equal(created.record.reviewStatus,'needs-review');
 assert.equal((await writeFoundation(env,uid,input,{actor:'assistant',token})).alreadyCreated,true);assert.equal(Object.keys((await readFoundations(env,uid)).root.entries).length,1);assert.equal(Object.keys((await readFoundations(env,'owner-b')).root.entries).length,0);
 await assert.rejects(writeFoundation(env,uid,{...input,title:'Another request payload'},{actor:'assistant',token}),e=>e.status===409);
 env.BUCKET.conflict=true;await assert.rejects(writeFoundation(env,uid,{version:1,text:'A conflict'},{id:created.record.id,actor:'browser',token}),e=>e.status===409);assert.equal((await readFoundations(env,uid)).root.entries[created.record.id].text,'');
 const archived=await writeFoundation(env,uid,{version:1,archived:true},{id:created.record.id,actor:'browser',token});assert.equal(archived.record.archived,true);assert.equal((await callFoundations('list_foundations',{},token,env)).entries.length,0);assert.equal((await callFoundations('get_foundation_history',{id:created.record.id},token,env)).revisions.length,2);
 await assert.rejects(writeFoundation(env,uid,{title:'No version'},{id:created.record.id,actor:'browser',token}),e=>e.status===400);
});
test('Website rejects anonymous/cross-site access, verifies Firebase identity and enforces link ownership',async t=>{
 const env={BUCKET:bucket()},original=globalThis.fetch;const fakeToken='head.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.signature';
 globalThis.fetch=async url=>String(url).startsWith('https://identitytoolkit.googleapis.com')?Response.json({users:[{localId:uid}]}):Response.json(null);t.after(()=>globalThis.fetch=original);
 const request=(method,value,origin='https://site.example')=>new Request('https://site.example/api/foundations',{method,headers:{Origin:origin,Authorization:'Bearer '+fakeToken,'oai-authenticated-user-id':'site-owner'},...(value?{body:JSON.stringify(value)}:{})});
 assert.equal((await handleFoundations(new Request('https://site.example/api/foundations'),env)).status,401);assert.equal((await handleFoundations(request('POST',{},{origin:'wrong'}),env)).status,403);
 const input={requestId:'request-identifier-link',section:'principles',title:'Link attempt',noteId:'other-accounts-note'};assert.equal((await handleFoundations(request('POST',input),env)).status,400);assert.equal(env.BUCKET.records.size,0);
 const response=await handleFoundations(request('POST',{...input,noteId:'',confirmMeaning:true}),env);assert.equal(response.status,200);const record=(await response.json()).record;assert.equal(record.reviewStatus,'reviewed');assert.equal((await handleFoundations(request('GET'),env)).status,200);
});
test('Browser and ChatGPT tools share one archive, preserve history and expose the Foundations tool schemas',async t=>{
 const {handleDesktop}=await import('../worker/desktop.mjs');const env={BUCKET:bucket()};
 await env.BUCKET.put('chatgpt-links/site-owner.json',JSON.stringify({uid,refreshToken:'sample-refresh-token'}));
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
  if(String(url).startsWith('https://securetoken.googleapis.com/'))return Response.json({project_id:'desktop-6562f',user_id:uid,id_token:'sample-id-token',refresh_token:'sample-refresh-token'});
  if(String(url).startsWith('https://identitytoolkit.googleapis.com/'))return Response.json({users:[{localId:uid}]});
  throw new Error('Unexpected external request');
 };t.after(()=>globalThis.fetch=original);
 const rpc=async(method,params)=>{const response=await handleDesktop(new Request('https://site.example/mcp',{method:'POST',headers:{'oai-authenticated-user-id':'site-owner','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),env);return (await response.json()).result;};
 const tools=(await rpc('tools/list',{})).tools;for(const name of ['list_foundations','get_foundation','create_foundation','update_foundation','get_foundation_history'])assert.ok(tools.some(t=>t.name===name));
 const invalid=await rpc('tools/call',{name:'create_foundation',arguments:{requestId:'request-browser-chat-share',section:'realizations',title:'A shared insight',confirmMeaning:true}});assert.equal(invalid.isError,true);
 const created=await rpc('tools/call',{name:'create_foundation',arguments:{requestId:'request-browser-chat-share',section:'realizations',title:'A shared insight',currentInterpretation:'An assistant proposal.'}});assert.ok(!created.isError,JSON.stringify(created));const result=created.structuredContent??JSON.parse(created.content[0].text);assert.equal(result.record.reviewStatus,'needs-review');
 const fakeToken='head.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.signature';const headers={Origin:'https://site.example',Authorization:'Bearer '+fakeToken,'oai-authenticated-user-id':'site-owner'};
 const browser=await (await handleFoundations(new Request('https://site.example/api/foundations',{headers}),env)).json();assert.equal(browser.entries[0].id,result.record.id);
 const review=await handleFoundations(new Request('https://site.example/api/foundations/'+result.record.id,{method:'PUT',headers,body:JSON.stringify({version:1,confirmMeaning:true})}),env);assert.equal(review.status,200);
 const updated=await rpc('tools/call',{name:'update_foundation',arguments:{id:result.record.id,version:2,currentInterpretation:'A revised proposed interpretation.'}});const revised=updated.structuredContent??JSON.parse(updated.content[0].text);assert.equal(revised.record.reviewStatus,'needs-review');assert.equal(revised.record.version,3);
 const history=await (await handleFoundations(new Request('https://site.example/api/foundations/'+result.record.id+'/history',{headers}),env)).json();assert.deepEqual(history.revisions.map(r=>r.version),[3,2,1]);assert.equal(history.revisions[1].reviewStatus,'reviewed');
});
test('Private attachment import accepts only the approved file capability and imports into the linked Firebase archive once',async()=>{
 const raw=JSON.stringify(doc),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),v=>v.toString(16).padStart(2,'0')).join('');
 const env={BUCKET:bucket(),FOUNDATIONS_IMPORT_TOKEN:'approved-upload-token',FOUNDATIONS_IMPORT_SHA256:digest};await env.BUCKET.put('chatgpt-links/site-owner.json',JSON.stringify({uid,refreshToken:'private-link-token'}));
 const request=(value,headers={})=>new Request('https://site.example/api/foundations/stage',{method:'POST',headers,body:value});
 assert.equal((await handleFoundations(request(raw,{'x-device-token':'reporter-token'}),env)).status,401);
 assert.equal((await handleFoundations(request(JSON.stringify({...doc,curatedAt:'changed'}),{'x-foundations-import-token':'approved-upload-token'}),env)).status,403);
 const imported=await handleFoundations(request(raw,{'x-foundations-import-token':'approved-upload-token'}),env);assert.equal(imported.status,200);assert.equal((await imported.json()).imported,9);assert.equal(Object.keys((await readFoundations(env,uid)).root.entries).length,9);
 const again=await (await handleFoundations(request(raw,{'x-foundations-import-token':'approved-upload-token'}),env)).json();assert.equal(again.alreadyImported,true);assert.equal(Object.keys((await readFoundations(env,'other-account')).root.entries).length,0);
});
