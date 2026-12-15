import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantActivity,activitySummary} from '../scripts/safe-reload.mjs';

const activity = (localResponse) => assistantActivity('http://fixture', {fetchImpl: async (input) => {
  const path = new URL(input).pathname;
  if(path === '/local/ollama/sessions') return localResponse();
  if(path === '/local/orchestration/state') return Response.json({runtime:{activeRunIds:[]}});
  return Response.json({tasks:[],sessions:[],terminals:[],runs:[]});
}});

test('a Local AI reply prevents safe reload while other providers are idle', async () => {
  const state=await activity(()=>Response.json({sessions:[{running:true}]}));
  assert.equal(state.known,true);
  assert.equal(state.busy,1);
  assert.match(activitySummary(state),/Local AI turn/);
});

test('older hosts without Local AI retain safe reload compatibility', async () => {
  const state=await activity(()=>new Response('Not found',{status:404}));
  assert.equal(state.known,true);
  assert.equal(state.busy,0);
});

test('failed Local AI status never establishes idle', async () => {
  const state=await activity(()=>new Response('Unavailable',{status:503}));
  assert.equal(state.known,false);
  assert.match(activitySummary(state),/Local AI turn/);
});
