import test from 'node:test';
import assert from 'node:assert/strict';
import { mountTogetherHandoffs } from '../public/claude-terminal.mjs';

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.hidden = false; this.ownText = ''; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; this.ownText = ''; }
  setAttribute(name, value) { this.attributes[name] = value; }
  set textContent(value) { this.ownText = String(value ?? ''); this.children = []; }
  get textContent() { return this.ownText + this.children.map(node => node.textContent).join(' '); }
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const walk = node => [node, ...node.children.flatMap(walk)];
function fixture(t, handle = () => ({ handoffs: [] })) {
  const savedDocument = globalThis.document; globalThis.document = { createElement: tag => new Element(tag) };
  const root = new Element('section'), calls = [], timers = new Map(); let sequence = 0, opens = 0;
  const ui = mountTogetherHandoffs({ root,
    request: async (path, body) => { calls.push({ path, body }); return handle(path, body); },
    onOpen: () => { opens++; }, newRequestId: () => 'request-1',
    schedule: (fn, delay) => { const id = ++sequence; timers.set(id, { fn, delay }); return id; },
    cancel: id => timers.delete(id),
  });
  t.after(() => { ui.lock(); globalThis.document = savedDocument; });
  return { ui, root, calls, timers, get opens() { return opens; },
    async tick() { const [id, next] = timers.entries().next().value ?? []; assert.ok(next, 'expected scheduled status refresh'); timers.delete(id); next.fn(); await flush(); },
  };
}
const job = (status, extra = {}) => ({ id: 'job-1', roomId: 'room-1', title: 'Build the usage ledger', status, agent: 'codex', reason: status === 'queued' ? 'Codex is busy; starts when free.' : 'Available provider allowance selected Codex.', ...extra });

test('explicit handoff stays in Together and independently follows queued, running and completed receipts', async t => {
  let jobs = [];
  const f = fixture(t, (path, body) => { if (body) jobs = [job('queued')]; return { handoffs: jobs }; });
  f.ui.setRoom('room-1'); f.ui.show(); await flush();
  assert.ok(f.calls.every(call => !call.body), 'opening a conversation never authorizes execution');
  assert.equal(f.root.hidden, true);
  await f.ui.send();
  assert.deepEqual(f.calls.at(-1), { path: '/local/together/handoff', body: { sessionId: 'room-1', requestId: 'request-1' } });
  assert.match(f.root.textContent, /Sent to dev.*Codex queued/); assert.match(f.root.textContent, /starts when free/);
  assert.equal(f.opens, 0); assert.equal([...f.timers.values()][0].delay, 4000);
  jobs = [job('running')]; await f.tick(); assert.match(f.root.textContent, /Codex running/);
  jobs = [job('completed')]; await f.tick(); assert.match(f.root.textContent, /Codex completed/); assert.equal(f.timers.size, 0);
  walk(f.root).find(node => node.tagName === 'button' && node.textContent === 'Open Development').onclick(); assert.equal(f.opens, 1);
  assert.equal(f.calls.filter(call => call.body).length, 1, 'polling never starts another task');
});

test('reload restores backend handoffs, paused work refreshes slowly and hidden surfaces suspend status traffic', async t => {
  const f = fixture(t, () => ({ handoffs: [job('paused', { agent: 'claude', reason: 'Waiting for allowance reset.' })] }));
  f.ui.setRoom('room-1'); f.ui.show(); await flush();
  assert.match(f.root.textContent, /Claude paused/); assert.equal([...f.timers.values()][0].delay, 15000);
  f.ui.hide(); assert.equal(f.timers.size, 0); assert.match(f.root.textContent, /Waiting for allowance reset/);
  f.ui.show(); await flush(); assert.equal(f.calls.length, 2); assert.ok(f.calls.every(call => !call.body));
});

test('handoff retries retain authorization request identity and duplicate clicks cannot submit twice', async t => {
  const pending = defer(); let attempts = 0;
  const f = fixture(t, (path, body) => {
    if (!body) return { handoffs: [] };
    if (++attempts === 1) throw new Error('Connection lost');
    return pending.promise;
  });
  f.ui.setRoom('room-1'); f.ui.show(); await flush();
  await assert.rejects(f.ui.send(), /Connection lost/); assert.match(f.root.textContent, /Connection lost/);
  assert.doesNotMatch(f.root.textContent, /Sent to dev/, 'a failed submission cannot claim a receipt');
  const sending = f.ui.send(); await f.ui.send(); await f.ui.refresh();
  pending.resolve({ handoffs: [job('queued')] }); await sending;
  const writes = f.calls.filter(call => call.body);
  assert.equal(writes.length, 2); assert.equal(writes[0].body.requestId, writes[1].body.requestId);
  assert.match(f.root.textContent, /Codex queued/);
});

test('room changes and locking reject delayed private responses; job text remains literal', async t => {
  const delayed = defer();
  const f = fixture(t, path => path.includes('room-1') ? delayed.promise : { handoffs: [job('queued', { roomId: 'room-2', title: '<script>literal task</script>', agent: null })] });
  f.ui.setRoom('room-1'); f.ui.show(); f.ui.setRoom('room-2'); await flush();
  delayed.resolve({ handoffs: [job('running', { title: 'Private first room' })] }); await flush();
  assert.equal(f.root.textContent.includes('Private first room'), false); assert.match(f.root.textContent, /Agent queued/);
  assert.match(f.root.textContent, /<script>literal task<\/script>/); assert.equal(walk(f.root).some(node => node.tagName === 'script'), false);
  f.ui.lock(); assert.equal(f.root.textContent, ''); assert.equal(f.root.hidden, true); assert.equal(f.timers.size, 0);
});

test('status failures retain the last receipt and retry without authorizing work', async t => {
  let fail = false;
  const f = fixture(t, () => { if (fail) throw Error('Offline'); return { handoffs: [job('queued')] }; });
  f.ui.setRoom('room-1'); f.ui.show(); await flush(); fail = true; await f.tick();
  assert.match(f.root.textContent, /Codex queued/); assert.match(f.root.textContent, /status unavailable/); assert.equal(f.timers.size, 1);
  assert.ok(f.calls.every(call => !call.body));
});

test('pending owner verification and blocked work refresh until a later completion receipt', async t => {
  let current = job('awaiting-verification', { reason: 'Owner verification remains.' });
  const f = fixture(t, () => ({ handoffs: [current] }));
  f.ui.setRoom('room-1'); f.ui.show(); await flush();
  assert.match(f.root.textContent, /Awaiting verification/); assert.equal([...f.timers.values()][0].delay, 15000);
  current = job('blocked', { reason: 'A prerequisite needs attention.' }); await f.tick();
  assert.match(f.root.textContent, /Codex blocked/); assert.equal([...f.timers.values()][0].delay, 15000);
  current = job('completed', { reason: 'Owner evidence verified.' }); await f.tick();
  assert.match(f.root.textContent, /Codex completed/); assert.equal(f.timers.size, 0);
  assert.ok(f.calls.every(call => !call.body));
});

test('queued task controls are scoped to this room and retries preserve the control request ID', async t => {
  let current = job('queued'), failed = false;
  const f = fixture(t, (path, body) => {
    if (body?.action === 'pause' && !failed) { failed = true; throw Error('Connection lost'); }
    if (body?.action) current = job(({ pause: 'paused', resume: 'queued', cancel: 'cancelled' })[body.action]);
    return { handoffs: [current] };
  });
  f.ui.setRoom('room-1'); f.ui.show(); await flush();
  assert.ok(walk(f.root).some(node => node.tagName === 'button' && node.textContent === 'Pause'));
  await assert.rejects(f.ui.control('job-1', 'pause'), /Connection lost/);
  await f.ui.control('job-1', 'pause'); assert.match(f.root.textContent, /Codex paused/);
  assert.ok(walk(f.root).some(node => node.tagName === 'button' && node.textContent === 'Resume'));
  await f.ui.control('job-1', 'resume'); await f.ui.control('job-1', 'cancel');
  assert.match(f.root.textContent, /Codex cancelled/); assert.equal(f.timers.size, 0);
  const writes = f.calls.filter(call => call.body);
  assert.ok(writes.every(call => call.path === '/local/together/handoffs/control' && call.body.sessionId === 'room-1' && call.body.id === 'job-1'));
  assert.equal(writes[0].body.requestId, writes[1].body.requestId);
  assert.deepEqual(writes.map(call => call.body.action), ['pause', 'pause', 'resume', 'cancel']);
  await assert.rejects(f.ui.control('foreign-job', 'cancel'), /current Together conversation/);
});

test('typed-command receipts appear immediately and reject delayed polling and foreign-room events', async t => {
  const pending = defer(), f = fixture(t, () => pending.promise);
  f.ui.setRoom('room-1'); f.ui.show();
  f.ui.acceptReceipt({ sessionId: 'room-1', handoffs: [job('queued')] });
  assert.match(f.root.textContent, /Codex queued/);
  pending.resolve({ handoffs: [] }); await flush();
  assert.match(f.root.textContent, /Codex queued/, 'a poll from before submission cannot erase the receipt');
  f.ui.acceptReceipt({ sessionId: 'room-2', handoffs: [job('completed', { roomId: 'room-2' })] });
  assert.match(f.root.textContent, /Codex queued/);
});

test('named handoff choices use the durable Development endpoint with the requested worker', async t => {
  const f = fixture(t, () => ({ handoffs: [job('queued', { agent: 'claude' })] }));
  f.ui.setRoom('room-1'); await f.ui.send({ requestedAgent: 'claude' });
  assert.deepEqual(f.calls.at(-1).body, { sessionId: 'room-1', requestId: 'request-1', requestedAgent: 'claude' });
  assert.match(f.root.textContent, /Claude queued/);
});

test('queued tasks show actionable blockers, check timing and honest execution state',async t=>{
 const f=fixture(t,()=>({handoffs:[job('queued',{blockers:[{code:'quota',label:'Provider allowance',detail:'Codex is ahead of the weekly pace.',action:'Wait for the budget to catch up.'},{code:'checkout',label:'Source changes',detail:'75 files have changes.',action:'Commit or stash the changes.'}],checkedAt:'2026-12-02T23:00:00Z',retry:{automatic:true,intervalMs:10000},executionStarted:false,canCheckNow:true})]}));
 f.ui.setRoom('room-1');f.ui.show();await flush();
 assert.match(f.root.textContent,/Waiting: Provider allowance · Source changes/);
 assert.match(f.root.textContent,/75 files have changes/);assert.match(f.root.textContent,/Commit or stash/);
 assert.match(f.root.textContent,/Execution not started/);assert.match(f.root.textContent,/Checks automatically every 10s/);
 assert.ok(walk(f.root).some(node=>node.tagName==='button'&&node.textContent==='Check now'));
});

test('Check now rechecks existing room tasks once, rejects stale polling and never submits a new handoff',async t=>{
 const pending=defer();let checks=0;
 const f=fixture(t,(path,body)=>{if(path.endsWith('/check')){checks++;return pending.promise;}return{handoffs:[job('queued',{canCheckNow:true})]};});
 f.ui.setRoom('room-1');f.ui.show();await flush();
 const checking=f.ui.checkNow('job-1');await f.ui.checkNow('job-1');await f.ui.refresh();
 assert.equal(checks,1);assert.match(f.root.textContent,/Checking blockers/);
 assert.ok(walk(f.root).filter(node=>node.tagName==='button'&&node.textContent==='Check now').every(node=>node.disabled));
 pending.resolve({handoffs:[job('queued',{reason:'Still waiting for quota.',checkedAt:'2026-12-02T23:10:00Z'})]});await checking;
 assert.deepEqual(f.calls.filter(call=>call.body),[{path:'/local/together/handoffs/check',body:{sessionId:'room-1',id:'job-1'}}]);
 assert.match(f.root.textContent,/Still waiting for quota/);
 await assert.rejects(f.ui.checkNow('foreign'),/this conversation/);
});

test('failed Check now keeps the last receipt and cannot restore another room after switching',async t=>{
 const pending=defer();let fail=true;
 const f=fixture(t,(path,body)=>path.endsWith('/check')?(fail?Promise.reject(Error('Offline check')):pending.promise):{handoffs:[job('queued')]});
 f.ui.setRoom('room-1');f.ui.show();await flush();
 await assert.rejects(f.ui.checkNow(),/Offline check/);assert.match(f.root.textContent,/Codex queued/);assert.match(f.root.textContent,/Offline check/);
 fail=false;const checking=f.ui.checkNow();f.ui.setRoom('room-2');await flush();
 pending.resolve({handoffs:[job('running',{title:'Private old room'})]});await checking;
 assert.doesNotMatch(f.root.textContent,/Private old room/);
});

test('nine-step progress distinguishes verified implementation from unfinished release and delivered feedback',async t=>{
 const steps=['discussion','plan','handoff','objective','resources','execution','verification','release','feedback'].map((id,index)=>({id,title:'Step '+(index+1),status:index<7?'passed':'pending'}));
 const f=fixture(t,()=>({handoffs:[job('completed',{executionStarted:true,loop:{steps,releasePermissions:{integrate:true,push:true}},feedback:{deliveredAt:'2026-12-03T04:00:00Z'}})]}));
 f.ui.setRoom('room-1');f.ui.show();await flush();assert.match(f.root.textContent,/verified · release pending/);assert.match(f.root.textContent,/7\/9 steps evidenced/);assert.match(f.root.textContent,/Latest result saved back to Together/);assert.match(f.root.textContent,/push authorized/);
});

 test('verified work keeps polling until release and feedback receipts arrive',async t=>{
 let steps=[{id:'release',status:'pending'},{id:'feedback',status:'pending'}];
 const f=fixture(t,()=>({handoffs:[job('completed',{loop:{steps}})]}));f.ui.setRoom('room-1');f.ui.show();await flush();
 assert.doesNotMatch(f.root.textContent,/Queue clear/);assert.equal(f.timers.size,1);
 steps=[{id:'release',status:'passed'},{id:'feedback',status:'recorded'}];await f.tick();assert.match(f.root.textContent,/Queue clear/);assert.equal(f.timers.size,0);
 });
