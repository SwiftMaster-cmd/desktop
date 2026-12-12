import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalAiTools, bookTools} from '../local-host/local-ai-tools.mjs';

test('owner Alpaca paper tools force paper mode, stable IDs and explicit owner sales', async () => {
  const calls = [];
  const tools = createLocalAiTools({runImpl:async (bin,args) => {calls.push({bin,args}); return {code:0,out:JSON.stringify({ok:true,state:'submitted'}),err:''};}});
  await tools.call('alpaca_paper_status', {mode:'live'});
  await tools.call('alpaca_paper_buy', {symbol:'voo',usd:25,requestId:'paper-once-1',mode:'live'});
  await tools.call('alpaca_paper_buy', {symbol:'VOO',usd:25,requestId:'paper-once-1'});
  await tools.call('alpaca_paper_sell', {symbol:'VOO',quantity:'all',requestId:'paper-sale-1',dryRun:true});
  assert.deepEqual(calls.map(c=>c.args), [
    ['book','status','owner','--paper'],
    ['buy','VOO','25','--book','owner','--paper','--request-id=paper-once-1'],
    ['buy','VOO','25','--book','owner','--paper','--request-id=paper-once-1'],
    ['sell','VOO','all','--book','owner','--owner','--paper','--request-id=paper-sale-1','--dry'],
  ]);
  assert.ok(calls.every(c=>c.bin.endsWith('/.local/bin/alpaca')));
  assert.deepEqual(calls[1],calls[2],'retry preserves the complete broker request identity');
  // Members get only their own Alpaca paper book, never the owner's paper or live tools.
  const mcalls = [], member = bookTools('gabe',{runImpl:async(bin,args)=>{mcalls.push(args);return {code:0,out:'{"ok":true,"mode":"paper"}',err:''};}});
  assert.ok(!member.names.some(n=>n.startsWith('alpaca_paper_')||n==='alpaca_status'||n==='alpaca_buy_live'),'members never inherit owner Alpaca access');
  await member.call('alpaca_my_book',{}); await member.call('alpaca_buy',{symbol:'vti',usd:5,requestId:'g1'}); await member.call('alpaca_sell',{symbol:'VTI',quantity:'all',requestId:'g2'});
  assert.deepEqual(mcalls.map(a=>a.slice(0,3)),[['book','status','gabe'],['buy','VTI','5'],['sell','VTI','all']]);
  assert.ok(mcalls.slice(1).every(a=>a[a.indexOf('--book')+1]==='gabe' && !a.includes('--owner')));
});

test('invalid paper order inputs never reach a subprocess and blocked/unknown receipts are preserved', async () => {
  let calls=0;
  const tools=createLocalAiTools({runImpl:async()=>{calls++;return {code:3,out:JSON.stringify({ok:false,state:'unknown',requestId:'held-id',message:'Reconcile before retrying.'}),err:''};}});
  for (const input of [
    {symbol:'VOO',usd:1}, {symbol:'VOO',usd:NaN,requestId:'r1'}, {symbol:'VOO',usd:-1,requestId:'r1'},
    {symbol:'VOO; ls',usd:1,requestId:'r1'}, {symbol:'VOO',usd:1,requestId:'--live'}, {symbol:'VOO',usd:1,requestId:'r1',dryRun:'true'},
  ]) assert.match(await tools.call('alpaca_paper_buy',input),/^Tool error:/);
  assert.match(await tools.call('alpaca_paper_sell',{symbol:'VOO',quantity:'--live',requestId:'r1'}),/^Tool error:/);
  assert.equal(calls,0);
  const result=JSON.parse(await tools.call('alpaca_paper_buy',{symbol:'VOO',usd:1,requestId:'held-id'}));
  assert.equal(result.state,'unknown');assert.equal(result.requestId,'held-id');assert.equal(result.mode,'paper');
  assert.equal(calls,1);
  const wrongMode=createLocalAiTools({runImpl:async()=>({code:0,out:JSON.stringify({ok:true,mode:'live'}),err:''})});
  assert.match(await wrongMode.call('alpaca_paper_buy',{symbol:'VOO',usd:1,requestId:'r1'}),/did not match paper mode/);
});
