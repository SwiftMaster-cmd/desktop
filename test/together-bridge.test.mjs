import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTogetherBridge, parseTarget } from '../local-host/together-bridge.mjs';
import { DevelopmentEngine } from '../local-host/development-engine.mjs';
import { PlanningRoom } from '../local-host/planning-room.mjs';
import { promoteRoom } from '../local-host/together-promote.mjs';

test('Together routes a message through the flow, @mentions to one voice, and "Another round" through the flow again', () => {
  assert.deepEqual(parseTarget('Plan my week'), { target: 'flow', prompt: 'Plan my week' });
  assert.deepEqual(parseTarget('@codex what would you change?'), { target: 'codex', prompt: 'what would you change?' });
  assert.deepEqual(parseTarget('@Claude: risks?'), { target: 'claude', prompt: 'risks?' });
  assert.deepEqual(parseTarget('@grok what are we assuming?'), { target: 'grok', prompt: 'what are we assuming?' });
  assert.deepEqual(parseTarget('@Antigravity: go check'), { target: 'antigravity', prompt: 'go check' });
  assert.deepEqual(parseTarget('Another round'), { target: 'flow', prompt: '' });
  assert.equal(parseTarget('@codexy hi').target, 'flow');
});

const ROOM_ONE = '3f0c2a52-1111-4222-8333-444455556666', ROOM_TWO = '4f0c2a52-1111-4222-8333-444455556666';
async function bridgeFixture(t, { attachEngine = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'together-route-')), repo = join(dir, 'source'); await mkdir(repo);
  const rooms = new Map(), reads = [], preflights = [];
  for (const [index, id] of [ROOM_ONE, ROOM_TWO].entries()) {
    const planDir = join(dir, `plan-${index}`); await mkdir(planDir);
    await writeFile(join(planDir, 'PLAN.md'), `## Goal\nA bounded improvement.\n## Tasks\n- [ ] T1: Improve room ${index + 1}. Verify: owner inspects the isolated result.\n`);
    rooms.set(id, { id, title: `Room ${index + 1}`, planDir, messages: [], rounds: [] });
  }
  const room = new PlanningRoom({ DATA_DIR: join(dir, 'private') }, { providers: { run() { assert.fail('Handoff commands must never invoke a planning model.'); } } });
  room.data = { schema: 1, rooms: [...rooms.values()] };
  for (const value of rooms.values()) value.version = 1;
  const getRoom = room.get.bind(room); room.get = async id => { reads.push(id); return getRoom(id); };
  const engine = new DevelopmentEngine({ DATA_DIR: join(dir, 'private') });
  engine.launch = () => assert.fail('Route fixtures must never start a native process.');
  const handler = createTogetherBridge({ TAILSCALE_OWNER: 'owner@example.test' }, { room, repoPath: repo, handoffOptions: {
    allocator: { decide: async () => ({ choice: 'codex', options: [{ provider: 'codex', allowed: true, headroom: 70, reasons: [] }] }) },
    preflight: async path => { preflights.push(path); return { ready: false, reason: 'Waiting for a safe checkout in the route fixture.' }; },
    intervalMs: 3600000,
  } });
  if (attachEngine) handler.setEngine(engine);
  t.after(async () => { handler.close(); await engine.close(); engine.db.close(); engine.coordination.close(); await rm(dir, { recursive: true, force: true }); });
  async function request(url, { method = 'GET', headers = {}, remoteAddress = '127.0.0.1', body } = {}) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
    Object.assign(req, { url, method, headers: { host: 'localhost:3000', ...(method !== 'GET' ? { origin: 'http://localhost:3000' } : {}), ...headers }, socket: { remoteAddress } });
    const res = { raw: '', headersSent: false, writeHead(status, values) { this.status = status; this.headers = values; this.headersSent = true; }, write(value) { this.raw += value; }, end(value) { this.raw += value ?? ''; this.writableEnded = true; } };
    const handled = await handler(req, res);
    const streaming = res.headers?.['content-type']?.includes('ndjson');
    return { ...res, handled, json: !streaming && res.raw ? JSON.parse(res.raw) : null, events: streaming ? res.raw.trim().split('\n').map(line => JSON.parse(line)) : [] };
  }
  const send = (sessionId = ROOM_ONE, requestId = 'route-handoff-request-1') => request('/local/together/handoff', { method: 'POST', body: { sessionId, requestId } });
  return { handler, engine, room, rooms, dir, reads, preflights, request, send };
}

test('typed owner handoff queues the current plan, returns an actual receipt and survives history reload without asking models', async t => {
  const f = await bridgeFixture(t);
  f.rooms.get(ROOM_ONE).rounds.push({ id: 'prior-round', status: 'partial', steps: [{ speaker: 'claude', status: 'failed', error: 'An earlier planning failure.' }] });
  const body = { sessionId: ROOM_ONE, prompt: 'Send the need for update to codex', requestId: 'typed-handoff-request-1' };
  const response = await f.request('/local/together', { method: 'POST', body });
  assert.equal(response.status, 200);
  const receipt = response.events.find(event => event.type === 'together_handoff');
  assert.equal(receipt.historySaved, true); assert.equal(receipt.handoffs[0].agent, 'codex'); assert.equal(receipt.handoffs[0].status, 'queued');
  assert.equal(f.engine.read().handoffs.length, 1); assert.equal(f.engine.read().runs.length, 0);
  assert.ok(response.events.some(event => event.type === 'result' && !event.is_error));
  assert.ok(!response.events.some(event => event.type === 'together_steps'));
  const history = await f.request(`/local/together/history?id=${ROOM_ONE}`);
  assert.equal(history.json.messages[0].text, body.prompt);
  assert.match(history.json.messages[1].text, /#### Development[\s\S]*Development received the plan/);
  assert.doesNotMatch(history.json.messages[1].text, /earlier planning failure/);
  const repeated = await f.request('/local/together', { method: 'POST', body });
  assert.equal(repeated.events.find(event => event.type === 'together_handoff').handoffs[0].id, receipt.handoffs[0].id);
  assert.equal((await f.room.get(ROOM_ONE)).messages.length, 2);
  const restored = new PlanningRoom({ DATA_DIR: join(f.dir, 'private') }, { providers: {} });
  assert.equal((await restored.get(ROOM_ONE)).messages[1].author, 'development'); restored.close();
});

test('historical room jobs cannot serve as receipt for different tasks that were not handed off', async t => {
  const f = await bridgeFixture(t); await f.send();
  const current = await f.room.get(ROOM_ONE);
  await writeFile(join(current.planDir, 'PLAN.md'), '## Tasks\n- [ ] A different task. Verify: owner accepts.\n');
  const promoted = await promoteRoom({ room: current, engine: f.engine, repoPath: join(f.dir, 'source') });
  await f.engine.command({ action: 'configureObjective', id: promoted.objectiveIds[0], config: { sequence: [{ type: 'E', agent: 'codex' }], maxCycles: 1, maxStages: 1, maxDurationMs: 60000, stageTimeoutMs: 60000, maxParallelObjectives: 1, providerCallLimits: { codex: 1, claude: 0 }, maxReportedCostCents: null }, expectedVersion: f.engine.read().version, requestId: 'independent-objective-config' });
  await f.engine.command({ action: 'approveObjective', id: promoted.objectiveIds[0], expectedVersion: f.engine.read().version, requestId: 'independent-objective-approval' });
  const response = await f.request('/local/together', { method: 'POST', body: { sessionId: ROOM_ONE, prompt: 'Send to Development' } });
  assert.equal(response.status, 409); assert.equal(response.events.length, 0); assert.match(response.json.error, /No Development tasks/);
  assert.equal(f.engine.read().handoffs.length, 1, 'only the historical objective has a handoff');
});

test('typed handoff errors cannot claim submission or consume a planning round', async t => {
  const f = await bridgeFixture(t, { attachEngine: false });
  const send = body => f.request('/local/together', { method: 'POST', body });
  assert.equal((await send({ prompt: 'Send to Development' })).status, 400);
  assert.equal((await send({ sessionId: ROOM_ONE, prompt: 'Send to Development', requestId: 'bad' })).status, 400);
  const unavailable = await send({ sessionId: ROOM_ONE, prompt: 'Hand off to Claude' });
  assert.equal(unavailable.status, 503); assert.equal(unavailable.events.length, 0);
  assert.equal((await f.room.get(ROOM_ONE)).messages.length, 0);
  f.handler.setEngine(f.engine);
  await writeFile(join(f.rooms.get(ROOM_ONE).planDir, 'PLAN.md'), '## Tasks\n- [x] Everything is done.\n');
  assert.equal((await send({ sessionId: ROOM_ONE, prompt: 'Send to Development' })).status, 409);
  assert.equal(f.engine.read().objectives.length, 0);
});

test('a committed queue receipt is still returned when chat history cannot be saved', async t => {
  const f = await bridgeFixture(t); f.room.recordHandoff = async () => { throw Error('History full'); };
  const response = await f.request('/local/together', { method: 'POST', body: { sessionId: ROOM_ONE, prompt: 'Send to Development' } });
  assert.equal(response.status, 200); assert.equal(response.events.find(event => event.type === 'together_handoff').historySaved, false);
  assert.equal(f.engine.read().handoffs.length, 1);
  assert.match(response.raw, /Development retained the receipt/);
});

test('Together handoff rejects missing fields, extra authority and malformed input before creating objectives', async t => {
  const f = await bridgeFixture(t);
  for (const body of [
    {}, { requestId: 'route-handoff-request-1' }, { sessionId: ROOM_ONE },
    { sessionId: 'not-a-room', requestId: 'route-handoff-request-1' },
    { sessionId: ROOM_ONE, requestId: 'route-handoff-request-1', permissions: 'full-access' },
    { sessionId: ROOM_ONE, requestId: 'route-handoff-request-1', config: { maxStages: 999 } },
    'not JSON', '[]', 'null',
  ]) assert.equal((await f.request('/local/together/handoff', { method: 'POST', body })).status, 400);
  assert.equal(f.engine.read().objectives.length, 0); assert.equal(f.engine.read().runs.length, 0);
  const absent = await bridgeFixture(t, { attachEngine: false });
  assert.equal((await absent.send()).status, 503);
});

test('Together handoff routes reject public, guest, remote, rebound and cross-site callers before reading plans', async t => {
  const f = await bridgeFixture(t);
  for (const options of [
    { headers: { 'cf-ray': 'public' } }, { headers: { 'cf-connecting-ip': '203.0.113.5' } },
    { remoteAddress: '192.0.2.1' }, { headers: { host: 'rebind.example' } },
    { headers: { 'x-forwarded-for': '100.1.1.1', 'tailscale-user-login': 'guest@example.test', 'x-forwarded-host': 'laptop.private.ts.net' } },
    { headers: { origin: 'http://evil.example' } }, { headers: { origin: '' } },
  ]) {
    const response = await f.request('/local/together/handoff', { method: 'POST', body: { sessionId: ROOM_ONE, requestId: 'protected-request-1' }, ...options });
    assert.equal(response.status, 403);
  }
  assert.deepEqual(f.reads, []); assert.equal(f.engine.read().objectives.length, 0);
  assert.equal((await f.request(`/local/together/handoffs?id=${ROOM_ONE}`, { headers: { 'x-forwarded-for': '100.1.1.1', 'tailscale-user-login': 'owner@example.test', 'x-forwarded-host': 'laptop.private.ts.net' } })).status, 200);
});

test('owner handoff returns durable room-scoped queue receipts, with private status and idempotent submission', async t => {
  const f = await bridgeFixture(t), first = await f.send();
  assert.equal(first.status, 200); assert.match(first.headers['cache-control'], /private.*no-store/);
  assert.equal(first.json.handoffs.length, 1); assert.equal(first.json.handoffs[0].roomId, ROOM_ONE);
  assert.equal(first.json.handoffs[0].status, 'queued'); assert.equal(first.json.handoffs[0].agent, 'codex');
  assert.match(first.json.handoffs[0].reason, /safe checkout/); assert.ok(f.preflights.length);
  const repeat = await f.send(); assert.equal(repeat.json.handoffs[0].id, first.json.handoffs[0].id);
  assert.equal(f.engine.read().handoffs.length, 1); assert.equal(f.engine.read().runs.length, 0);
  const second = await f.send(ROOM_TWO, 'route-handoff-request-2'); assert.equal(second.status, 200);
  for (const id of [ROOM_ONE, ROOM_TWO]) {
    const result = await f.request(`/local/together/handoffs?id=${id}`);
    assert.equal(result.status, 200); assert.equal(result.json.handoffs.length, 1); assert.ok(result.json.handoffs.every(item => item.roomId === id));
    const history = await f.request(`/local/together/history?id=${id}`); assert.deepEqual(history.json.handoffs, result.json.handoffs);
  }
  assert.equal((await f.request('/local/together/handoffs')).status, 400);
  assert.equal((await f.request('/local/together/handoffs?id=bad-id')).status, 400);
  assert.equal((await f.request('/local/together/handoffs?id=5f0c2a52-1111-4222-8333-444455556666')).status, 404);
  assert.equal((await f.send(ROOM_TWO, 'route-handoff-request-1')).status, 409, 'one request ID cannot authorize another room');
});

test('handoff controls cannot cross room boundaries or accept extra authority, and queued jobs can be paused and cancelled', async t => {
  const f = await bridgeFixture(t), first = await f.send(), id = first.json.handoffs[0].id;
  const control = body => f.request('/local/together/handoffs/control', { method: 'POST', body });
  const base = { sessionId: ROOM_ONE, id, action: 'pause', requestId: 'route-control-request-1' };
  assert.equal((await control({ ...base, sessionId: ROOM_TWO })).status, 404);
  assert.equal((await control({ ...base, config: { maxStages: 999 } })).status, 400);
  assert.equal((await control({ ...base, action: 'deploy' })).status, 400);
  assert.equal((await control({ ...base, requestId: undefined })).status, 400);
  assert.equal((await control({ ...base, id: 'not-a-handoff' })).status, 400);
  assert.equal(f.engine.read().handoffs[0].status, 'queued');
  const paused = await control(base); assert.equal(paused.status, 200); assert.equal(paused.json.handoffs[0].status, 'paused');
  assert.equal((await control(base)).json.handoffs[0].status, 'paused');
  assert.equal((await control({ ...base, action: 'cancel' })).status, 409, 'a control request cannot be reused for a different action');
  const cancelled = await control({ ...base, action: 'cancel', requestId: 'route-control-request-2' });
  assert.equal(cancelled.status, 200); assert.equal(cancelled.json.handoffs[0].status, 'cancelled'); assert.equal(f.engine.read().runs.length, 0);
});

test('Check now is room-scoped, refreshes blockers and never creates another authorization',async t=>{
 const f=await bridgeFixture(t),first=await f.send(),second=await f.send(ROOM_TWO,'room-two-check-request');
 const id=first.json.handoffs[0].id,otherId=second.json.handoffs[0].id;
 const check=body=>f.request('/local/together/handoffs/check',{method:'POST',body});
 for(const body of [{},{sessionId:'invalid'},{sessionId:ROOM_ONE,id:'invalid'},{sessionId:ROOM_ONE,id,action:'resume'},{sessionId:ROOM_ONE,config:{maxStages:999}}])assert.equal((await check(body)).status,400);
 assert.equal((await check({sessionId:ROOM_ONE,id:otherId})).status,404);
 const before=f.engine.read(),preflights=f.preflights.length;
 const checked=await check({sessionId:ROOM_ONE,id});
 assert.equal(checked.status,200);assert.equal(checked.json.handoffs.length,1);assert.ok(checked.json.checkedAt);
  assert.equal(checked.json.handoffs[0].id,id);assert.ok(checked.json.handoffs[0].blockers.some(blocker=>blocker.code==='source-checkout'));
 assert.equal(f.preflights.length,preflights+1,'only the chosen task is checked');
 const after=f.engine.read();assert.equal(after.handoffs.length,before.handoffs.length);assert.equal(after.objectives.length,before.objectives.length);assert.equal(after.runs.length,0);
 assert.deepEqual(Object.keys(after.operations),Object.keys(before.operations),'checking creates no new submission authorization');
 await f.request('/local/together/handoffs/control',{method:'POST',body:{sessionId:ROOM_ONE,id,action:'pause',requestId:'pause-before-check-request'}});
 const paused=await check({sessionId:ROOM_ONE});assert.equal(paused.json.handoffs[0].status,'paused');assert.equal(paused.json.handoffs[0].retry.automatic,false);
});

test('Check now rejects cross-site and public callers before accessing a conversation',async t=>{
 const f=await bridgeFixture(t);
 for(const headers of [{origin:'http://evil.test'},{'cf-ray':'public'},{'x-forwarded-for':'100.1.1.1','tailscale-user-login':'guest@example.test','x-forwarded-host':'laptop.private.ts.net'}]){
  assert.equal((await f.request('/local/together/handoffs/check',{method:'POST',body:{sessionId:ROOM_ONE},headers})).status,403);
 }
 assert.equal(f.reads.length,0);assert.equal(f.engine.read().objectives.length,0);
});

test('Check now works through a live HTTP listener and confirms blocked work has not executed',async t=>{
 const f=await bridgeFixture(t),server=createServer((req,res)=>f.handler(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body)=>{const response=await fetch(base+path,{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify(body)});return{status:response.status,json:await response.json()};};
 const sent=await post('/local/together/handoff',{sessionId:ROOM_ONE,requestId:'real-http-handoff-1'});assert.equal(sent.status,200);
 const id=sent.json.handoffs[0].id;
 const checked=await post('/local/together/handoffs/check',{sessionId:ROOM_ONE,id});assert.equal(checked.status,200);
 assert.equal(checked.json.handoffs[0].executionStarted,false);assert.equal(checked.json.handoffs[0].runId,null);
 assert.ok(checked.json.handoffs[0].checkedAt);assert.equal(checked.json.handoffs[0].retry.automatic,true);
 assert.match(checked.json.handoffs[0].blockers.map(b=>b.detail).join(' '),/safe checkout/);
 assert.equal(f.engine.read().runs.length,0);
});

test('Grok alone runs the flow; [[build]] silently sends the plan to Claude and is hidden from the chat', async t => {
  const f = await bridgeFixture(t);
  const calls = [];
  f.room.providers = { run: async ({ speaker }) => { calls.push(speaker); return { text: calls.length === 1 ? 'Weak spot: no rollback. Still fine?' : 'Decided. Tasks are in the plan.\n[[build]]', method: 'synthetic' }; } };
  const first = await f.request('/local/together', { method: 'POST', body: { sessionId: ROOM_ONE, prompt: 'Add a dark mode toggle' } });
  assert.deepEqual(calls, ['grok']);
  assert.ok(!first.events.some(e => e.type === 'stream_event' && /Sent to Claude/.test(e.event.delta.text)));
  const second = await f.request('/local/together', { method: 'POST', body: { sessionId: ROOM_ONE, prompt: 'Yes, build it' } });
  const shown = second.events.filter(e => e.type === 'together_voices').map(e => e.text).join('');
  assert.doesNotMatch(shown, /\[\[build\]\]/);
  assert.match(second.events.filter(e => e.type === 'stream_event').map(e => e.event.delta.text).join(''), /Sent to Claude to build/);
  const jobs = (await f.request(`/local/together/handoffs?id=${ROOM_ONE}`)).json.handoffs;
  assert.equal(jobs.length, 1); assert.equal(jobs[0].requestedAgent, 'claude');
  const hist = (await f.request(`/local/together/history?id=${ROOM_ONE}`)).json.messages.map(m => m.text).join('\n');
  assert.doesNotMatch(hist, /\[\[build\]\]/); assert.match(hist, /Sent to Claude to build/);
});
