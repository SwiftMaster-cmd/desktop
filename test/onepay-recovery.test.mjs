import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {emptyFinance,applyFinance,financeStatus,onepaySources} from '../src/onepay.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
const rows=()=>Object.keys(onepaySources).map(id=>({id,status:'available',data:{value:'Synthetic previous value'}}));
const apply=(root,args)=>applyFinance(root,'publish_onepay_snapshot',args,{hash:JSON.stringify(args),hashData:fingerprint});
test('reauthorization failures keep previous source data and surface a fixed, actionable reason; success clears it',async()=>{
 const first=await apply(emptyFinance(),{expectedVersion:0,requestId:'synthetic-first-onepay-snapshot',sources:rows()}),failed=await apply(first.root,{expectedVersion:1,requestId:'synthetic-auth-failed-snapshot',sources:rows().map(r=>({id:r.id,status:'unavailable',reason:'reauthorize'}))});
 const source=JSON.parse(failed.root.payload).sources.accounts;assert.equal(source.data.value,'Synthetic previous value');assert.equal(source.lastSuccessAt,JSON.parse(first.root.payload).sources.accounts.lastSuccessAt);const status=financeStatus(failed.root,'scope');assert.equal(status.sources.accounts.failureReason,'reauthorize');assert.match(status.sources.accounts.notice,/Reconnect OnePay privately/);
 const restored=await apply(failed.root,{expectedVersion:2,requestId:'synthetic-restored-onepay-snapshot',sources:rows()});assert.equal(financeStatus(restored.root,'scope').sources.accounts.failureReason,null);
});
test('failure metadata cannot carry provider error text or unsupported reasons',async()=>{
 for(const reason of ['raw provider error with secret','constructor','__proto__'])await assert.rejects(apply(emptyFinance(),{expectedVersion:0,requestId:'synthetic-unsupported-onepay-reason',sources:rows().map(r=>({id:r.id,status:'unavailable',reason}))}),e=>e.status===400);
 await assert.rejects(apply(emptyFinance(),{expectedVersion:0,requestId:'synthetic-invalid-success-reason',sources:rows().map(r=>({...r,reason:'reauthorize'}))}),e=>e.status===400);
});
test('native Linux recovery contract: failed auth and unsafe tool metadata never invoke provider tools',()=>{
 const r=spawnSync('python3',['scripts/onepay/test_recovery.py'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.match(r.stderr,/Ran 4 tests/);
});
