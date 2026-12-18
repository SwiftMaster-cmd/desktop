import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGrokChatBridge, mapGrokTool } from '../local-host/grok-chat-bridge.mjs';

const session = '01a28a6a-79c3-7cc1-98a8-7ce37010723d';
// The real shape `grok -p --output-format stream-json` printed on this laptop (2.0.21).
const LINES = [
  { type: 'system', subtype: 'init', session_id: session, model: 'grok-4.7' },
  { type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } },
  { type: 'thinking', subtype: 'delta', text: 'hmm' },
  { type: 'assistant', message: { content: [{ type: 'text', text: "I'll run " }] }, timestamp_ms: 1 },
  { type: 'assistant', message: { content: [{ type: 'text', text: '`date`.' }] }, timestamp_ms: 1 },
  { type: 'assistant', message: { content: [{ type: 'text', text: "I'll run `date`." }] }, timestamp_ms: 2 },
  { type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { shellToolCall: { args: { command: 'date', description: 'Print date' } } } },
  { type: 'tool_call', subtype: 'completed', call_id: 'c1', tool_call: { shellToolCall: { args: { command: 'date' }, result: { success: { stdout: 'Fri', exitCode: 0 } } } } },
  { type: 'assistant', message: { content: [{ type: 'text', text: '20' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: '26' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: '2026' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: "I'll run `date`.2026", session_id: session, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 5 } },
];

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'grok-chat-'));
  const spawns = [], finished = [];
  const agentLaunches = {
    coordination: { attachProcess() {}, update() {}, finish(id, status, summary) { finished.push({ status, summary }); } },
    async prepare() { return { task: { id: 't1' }, workspace: { cwd: dir, sourceCwd: dir, isolated: false }, instructions: 'SHARED', processEnv: {} }; },
  };
  const handler = createGrokChatBridge({ DATA_DIR: dir }, {
    agentLaunches, replyFormat: 'KIT_FORMAT',
    spawnProcess: (bin, args, opts) => {
      const child = new EventEmitter(); let stdin = '';
      child.pid = 7; child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = { on() {}, end(v) { stdin = v; } };
      child.kill = (sig) => child.emit('close', null, sig);
      spawns.push({ bin, args, opts, stdin: () => stdin });
      setImmediate(() => { for (const l of LINES) child.stdout.write(JSON.stringify(l) + '\n'); child.emit('close', 0, null); });
      return child;
    },
  });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const request = async (path, { method = 'POST', body } = {}) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { url: path, method, headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, socket: { remoteAddress: '127.0.0.1' } });
    let done; const ended = new Promise((r) => { done = r; });
    const res = { raw: '', writeHead(s) { this.status = s; this.headersSent = true; }, write(s) { this.raw += s; }, end(s = '') { this.raw += s; this.writableEnded = true; done(); } };
    if (await handler(req, res)) await ended;
    return res;
  };
  return { dir, spawns, finished, request };
}

test('Grok chat: streams text once, shows tool rows, keeps the session and replies with the final segment', async (t) => {
  const f = await fixture(t);
  const res = await f.request('/local/grok', { body: { prompt: 'what year', mode: 'auto' } });
  assert.equal(res.status, 200);
  const events = res.raw.trim().split('\n').map(JSON.parse);
  const text = events.filter((e) => e.type === 'stream_event').map((e) => e.event.delta.text).join('');
  assert.equal(text, "I'll run `date`.2026", 'deltas once; the repeated whole segment is skipped');
  assert.ok(events.some((e) => e.type === 'system' && e.session_id === session));
  const use = events.find((e) => e.type === 'assistant').message.content[0];
  assert.deepEqual([use.name, use.input.command], ['Bash', 'date']);
  assert.equal(events.find((e) => e.type === 'user').message.content[0].is_error, false);
  const result = events.at(-1);
  assert.equal(result.type, 'result'); assert.equal(result.result, '2026'); assert.equal(result.is_error, false);
  const args = f.spawns[0].args;
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto'); assert.ok(args.includes('-p') && !args.includes('--resume'));
  assert.match(args[args.indexOf('--rules') + 1], /KIT_FORMAT[\s\S]*SHARED/);
  assert.equal(f.spawns[0].stdin(), 'what year', 'prompt goes over stdin, not argv');
  const log = JSON.parse(await readFile(join(f.dir, 'grok-chat', session + '.json'), 'utf8'));
  assert.deepEqual(log.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);

  await f.request('/local/grok', { body: { prompt: 'again', sessionId: session, mode: 'plan' } });
  const a2 = f.spawns[1].args;
  assert.equal(a2[a2.indexOf('--resume') + 1], session); assert.equal(a2[a2.indexOf('--permission-mode') + 1], 'plan');
  const list = JSON.parse((await f.request('/local/grok/sessions', { method: 'GET' })).raw);
  assert.equal(list.sessions[0].id, session);
});

test('Grok chat: unknown conversations and other paths are refused', async (t) => {
  const f = await fixture(t);
  const res = await f.request('/local/grok', { body: { prompt: 'x', sessionId: '11111111-1111-1111-1111-111111111111' } });
  assert.equal(res.status, 404); assert.equal(f.spawns.length, 0);
  assert.equal(mapGrokTool({ readToolCall: { args: { path: '/a' } } }).name, 'Read');
  assert.equal(mapGrokTool({}), null);
});
