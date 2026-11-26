import test from 'node:test';
import assert from 'node:assert/strict';
import {tools} from '../worker/desktop.mjs';
import {integrationSnapshot,discoverSchema} from '../src/integration.mjs';
test('discovery reflects callable actions and preserves proposed roadmap boundaries',()=>{
 const result=integrationSnapshot(tools);
 assert.equal(result.apis.find(a=>a.name==='submit_feature_request').status,'available');
 assert.equal(result.modules.find(m=>m.id==='developmentBridge').status,'available');
 assert.equal(result.modules.find(m=>m.id==='foundations').status,'available');
 assert.equal(result.modules.find(m=>m.id==='sharedInbox').status,'planned');
 assert.ok(result.tools.some(t=>t.name==='get_context'));
 for(const api of result.apis)assert.equal(api.status==='available',tools.some(t=>t.name===api.name));
 assert.match(result.connectionNotice,/not currently authorized/);
});
test('schema discovery returns exact live contract and rejects invented tools',()=>{
 const schema=discoverSchema(tools,'update_foundation');
 assert.deepEqual(schema.tools[0].inputSchema,tools.find(t=>t.name==='update_foundation').inputSchema);
 assert.equal(discoverSchema(tools,'not_implemented').error,'Unknown or unimplemented tool.');
 assert.equal(discoverSchema(tools).tools.length,tools.length);
 assert.ok(tools.find(t=>t.name==='get_capabilities').annotations.readOnlyHint);
});
