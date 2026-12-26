import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {getUIRegistry} from '../src/ui-registry.mjs';
import {getDesktopTools,registeredViews} from '../src/desktop-views.mjs';
import {tools,handleDesktop} from '../worker/desktop.mjs';
import {handleUIRegistry} from '../worker/ui-registry.mjs';
import {discoverSchema,integrationSnapshot} from '../src/integration.mjs';

test('registry covers the shared launcher routes with resolvable IDs and navigation',()=>{
 const {pages}=getUIRegistry(tools), ids=new Set(pages.map(page=>page.id));
 assert.equal(ids.size,pages.length);assert.equal(pages.length,registeredViews.length);
 for(const tool of getDesktopTools(true))assert.ok(pages.some(page=>page.view===tool.view&&page.title===tool.name));
 assert.ok(!getDesktopTools(false).some(tool=>tool.view==='calendar'));
 for(const page of pages){
  assert.equal(page.route,`/?view=${page.view}`);assert.match(page.id,/^ui\.page\.[a-z]+$/);
  assert.ok(!page.parentPageId||ids.has(page.parentPageId));
  for(const id of page.navigationPageIds)assert.ok(ids.has(id));
  assert.match(page.responsive.route,/Same registered route/);
 }
});

test('every component selector resolves to an actual static or mounted DOM ID',async()=>{
 const files=['public/index.html','public/development.mjs','public/integration.mjs','public/photos.mjs','public/music.mjs'];
 const source=(await Promise.all(files.map(path=>readFile(new URL('../'+path,import.meta.url),'utf8')))).join('\n');
 for(const page of getUIRegistry(tools).pages)for(const component of page.components){
  assert.match(component.selector,/^#[a-z][a-z0-9-]*$/);
  const id=component.selector.slice(1);
  assert.equal(component.id,`ui.component.${id}`);
  assert.ok(source.includes(`id="${id}"`)||source.includes(`id='${id}'`)||source.includes(`id = '${id}'`)||source.includes(`id = "${id}"`),`Missing DOM ID ${id}`);
 }
});

test('page selection rejects arbitrary URLs, private workspace routes and malformed inputs',()=>{
 assert.equal(getUIRegistry(tools,{pageId:'ui.page.calendar'}).pages.length,1);
 for(const pageId of ['https://example.com','/?view=notes','ui.page.Work','',null,[],{}])
  assert.throws(()=>getUIRegistry(tools,{pageId}),/Unknown pageId/);
 for(const args of [null,[],{url:'https://example.com'},{pageId:'ui.page.home',uid:'another-user'}])
  assert.throws(()=>getUIRegistry(tools,args),/optional registered pageId/);
});

test('action associations use live schemas and never invent an implemented capability',()=>{
 const live=new Map(tools.map(tool=>[tool.name,tool]));
 for(const page of getUIRegistry(tools).pages)for(const action of page.actions){
  assert.ok(live.has(action.name));assert.equal(action.readOnly,live.get(action.name).annotations?.readOnlyHint===true);
 }
 assert.deepEqual(getUIRegistry([],{pageId:'ui.page.context'}).pages[0].actions,[]);
 const schema=discoverSchema(tools,'get_ui_registry').tools[0];
 assert.equal(schema.annotations.readOnlyHint,true);
 assert.equal(schema.inputSchema.properties.pageId.enum.length,registeredViews.length);
 assert.ok(integrationSnapshot(tools).tools.some(t=>t.name==='get_ui_registry'));
});

test('MCP registry is authenticated discovery without account reads or session disclosure',async()=>{
 const body={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_ui_registry',arguments:{pageId:'ui.page.development'}}};
 const request=(authenticated=true)=>new Request('https://desktop.test/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(authenticated?{'oai-authenticated-user-id':'synthetic-user'}:{})},body:JSON.stringify(body)});
 assert.equal((await handleDesktop(request(false),{})).status,401);
 const env=new Proxy({},{get(){throw new Error('Registry must not access storage or sessions');}});
 const response=await handleDesktop(request(),env);const result=(await response.json()).result;
 assert.ok(!result.isError);const registry=JSON.parse(result.content[0].text);
 assert.equal(registry.pages[0].id,'ui.page.development');assert.match(registry.disclosure,/No personal content/);
 assert.ok(!JSON.stringify(registry).includes('synthetic-user'));
 body.params.arguments={pageId:'https://example.com'};
 assert.equal((await (await handleDesktop(request(),env)).json()).result.isError,true);
});

test('HTTP registry handles valid filters, bad queries and method restrictions',async()=>{
 const call=(suffix='',method='GET')=>handleUIRegistry(new Request('https://desktop.test/api/integration/ui'+suffix,{method}),tools);
 assert.equal((await call().json()).pages.length,registeredViews.length);
 assert.equal((await call('?pageId=ui.page.tools').json()).pages[0].id,'ui.page.tools');
 for(const suffix of ['?url=https://example.com','?pageId=ui.page.home&pageId=ui.page.tools','?pageId=unknown'])assert.equal(call(suffix).status,400);
 assert.equal(call('','POST').status,405);assert.equal(call().headers.get('cache-control'),'private, no-store');
});
