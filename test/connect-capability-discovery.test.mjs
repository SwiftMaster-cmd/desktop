import test from 'node:test';
import assert from 'node:assert/strict';
import {integrationSnapshot} from '../src/integration.mjs';
import {readCognitive} from '../src/cognitive-operations.mjs';
import {emptyHeartbeat,fingerprint} from '../src/intelligence-heartbeat.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {tools} from '../worker/desktop.mjs';

test('discovery advertises exactly the installed heartbeat adapters, including explicit-link Connect',()=>{
 const root=emptyHeartbeat();
 for(const available of [tools,tools.filter(t=>t.name!=='run_intelligence_heartbeat'),tools.filter(t=>t.name!=='run_cognitive_recall'),[]]){
  const snapshot=integrationSnapshot(available).cognitiveOperationRegistry;
  const registry=readCognitive(root,'get_cognitive_operation_registry',{},available);
  const enabled=registry.operations.filter(o=>o.heartbeatRunner.enabled).map(o=>o.id).sort();
  assert.deepEqual([...snapshot.heartbeatOperations].sort(),enabled);
  assert.equal(snapshot.heartbeatOperations.includes('connect'),available.some(t=>t.name==='run_intelligence_heartbeat'));
  assert.ok(['reflect','compress','consolidate'].every(id=>!snapshot.heartbeatOperations.includes(id)));
  assert.deepEqual(snapshot.enabledOperations,available.some(t=>t.name==='run_cognitive_recall')?['recall']:[]);
 }
});

test('Connect capability describes observed links without promising model inference or standalone execution',()=>{
 const snapshot=integrationSnapshot(tools).cognitiveOperationRegistry;
 assert.match(snapshot.heartbeatScope,/Connect.*explicit saved links/);
 assert.match(snapshot.heartbeatScope,/General Connect model reasoning.*planned/);
 assert.equal(snapshot.modelRouting,false);
 assert.equal(snapshot.scheduling,false);
 assert.ok(!snapshot.enabledOperations.includes('connect'));
 const operation=readCognitive(emptyHeartbeat(),'get_cognitive_operation',{operationId:'connect'},tools).operation;
 assert.equal(operation.executionMethod,'external-ai');
 assert.equal(operation.runner.enabled,false);
 assert.equal(operation.executionStatus.status,'not-recorded');
});

test('mutating a returned capability list cannot alter subsequent discovery or the installed registry',()=>{
 const first=integrationSnapshot(tools).cognitiveOperationRegistry;
 first.heartbeatOperations.splice(0,first.heartbeatOperations.length,'reflect');
 const second=integrationSnapshot(tools).cognitiveOperationRegistry;
 assert.ok(second.heartbeatOperations.includes('connect'));
 assert.ok(!second.heartbeatOperations.includes('reflect'));
 assert.equal(readCognitive(emptyHeartbeat(),'get_cognitive_operation',{operationId:'connect'},tools).operation.heartbeatRunner.enabled,true);
});

test('advertised Connect produces its native receipt through the actual heartbeat; discovery performs no execution or reads',async t=>{
 const f=await heartbeatFixture(),old=globalThis.fetch;
 globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);
 const call=(name,args={},actor='assistant')=>callHeartbeat(name,args,f.token,f.env,tools,{actor});
 await call('configure_intelligence_heartbeat',{expectedVersion:0,changes:{enabled:true},requestId:crypto.randomUUID()},'user');
 const sourceBefore=structuredClone([...f.db]),callsBefore=f.calls.length,rootBefore=structuredClone(f.root());
 assert.ok(integrationSnapshot(tools).cognitiveOperationRegistry.heartbeatOperations.includes('connect'));
 assert.equal(f.calls.length,callsBefore);assert.deepEqual(f.root(),rootBefore);
 await call('run_intelligence_heartbeat',{requestId:crypto.randomUUID(),accountScope:await fingerprint({purpose:'heartbeat-account',uid:f.uid}),deterministicOnly:true});
 const history=readCognitive(f.root(),'get_cognitive_operation_history',{operationId:'connect'},tools);
 assert.equal(history.records.length,1);
 assert.equal(history.records[0].receipt.executionMethod,'algorithm');
 assert.deepEqual(history.records[0].receipt.operationResult.connections,[{from:'livingContext:member',to:'contacts:person',relationship:'member',knowledgeType:'observation'}]);
 assert.deepEqual([...f.db],sourceBefore);assert.equal(f.providerCalls,0);
 const finalRoot=structuredClone(f.root()),finalCalls=f.calls.length;
 integrationSnapshot(tools);assert.equal(f.calls.length,finalCalls);assert.deepEqual(f.root(),finalRoot);
});
