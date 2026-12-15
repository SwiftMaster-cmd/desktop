import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAntigravityChatBridge, mapAntigravityTool } from '../local-host/antigravity-chat-bridge.mjs';

const session = '56598695-baa6-4169-a2e9-03d62e470043';

async function fixture(t, { onSpawn } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'antigravity-chat-'));
  const spawns = [], prepared = [], finished = [], killed = [];
  const coordination = {
    attachProcess() {},
    update() {},
    finish(id, status, summary) { finished.push({ id, status, summary }); },
  };
  const agentLaunches = {
    coordination,
    async prepare(input) {
      prepared.push(input);
      return {
        task: { id: 'test-task-' + prepared.length },
        workspace: { cwd: dir, sourceCwd: dir, isolated: false },
        instructions: 'Synthetic test instructions',
        processEnv: {},
      };
    },
  };
  const handler = createAntigravityChatBridge({ DATA_DIR: dir }, {
    agentLaunches,
    replyFormat: 'KIT_FORMAT',
    spawnProcess: (bin, args, opts) => {
      spawns.push({ bin, args, opts });
      const child = new EventEmitter();
      child.pid = 4242;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = (sig) => { killed.push(sig); child.emit('close', null, sig); };
      if (onSpawn) {
        onSpawn(child, args);
      } else {
        setImmediate(() => {
          child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high', cwd: dir } }) + '\n');
          child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'pwd', toolSummary: 'Check directory' } } } }) + '\n');
          child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'pwd' }, output: 'Command exited with code 0.\n\nCommand output:\n/tmp\n' } } }) + '\n');
          child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Synthetic ' } }) + '\n');
          child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'reply.' } }) + '\n');
          child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: session, status: 'SUCCESS', response: 'Synthetic reply.', duration_seconds: 1.2, usage: { input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50, thinking_tokens: 10 } } }) + '\n');
          child.emit('close', 0, null);
        });
      }
      return child;
    },
  });
  t.after(() => rm(dir, { recursive: true, force: true }));

  const request = async (path, { method = 'POST', body, headers = {} } = {}) => {
    const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = Readable.from(payload);
    Object.assign(req, {
      url: path,
      method,
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000', ...headers },
      socket: { remoteAddress: '127.0.0.1' },
    });
    let finish;
    const done = new Promise((resolve) => { finish = resolve; });
    const res = {
      raw: '',
      writeHead(status) { this.status = status; this.headersSent = true; },
      write(s) { this.raw += s; },
      end(s = '') { this.raw += s; this.writableEnded = true; finish(); },
    };
    const handled = await handler(req, res);
    if (handled) await done;
    const isNdjson = res.status === 200 && path === '/local/antigravity' && method === 'POST';
    return {
      handled,
      ...res,
      json: !isNdjson && res.raw ? JSON.parse(res.raw) : null,
      events: isNdjson && res.raw.trim() ? res.raw.trim().split('\n').map(JSON.parse) : [],
    };
  };

  return {
    dir, spawns, prepared, finished, killed, request, handler,
    async index() { return JSON.parse(await readFile(join(dir, 'antigravity-chat', 'sessions.json'), 'utf8')); },
  };
}

test('maps Desktop modes cleanly to agy CLI flags and coordination modes', async (t) => {
  const f = await fixture(t);
  const cases = [
    ['plan', 'plan', 'read-only', false],
    ['acceptEdits', 'accept-edits', 'edit', false],
    ['auto', 'auto', 'edit', false],
    ['bypassPermissions', 'auto', 'edit', true],
    ['unknown', 'auto', 'edit', false],
    ['__proto__', 'auto', 'edit', false],
  ];
  for (const [mode, cliMode, coordMode, skip] of cases) {
    const res = await f.request('/local/antigravity', { body: { prompt: 'Check mode', mode } });
    assert.equal(res.status, 200);
    const args = f.spawns.at(-1).args;
    const modeIdx = args.indexOf('--mode');
    assert.equal(args[modeIdx + 1], cliMode);
    assert.equal(args.includes('--dangerously-skip-permissions'), skip);
    assert.equal(f.prepared.at(-1).provider, 'antigravity');
    assert.equal(f.prepared.at(-1).mode, coordMode);
    assert.ok(args.some((a) => a.startsWith('--print=') && a.includes('KIT_FORMAT') && a.includes('Check mode')));
  }
});

test('translates agy stream-json events into chat UI stream events and persists history, sessions, and rename', async (t) => {
  const f = await fixture(t);
  const res = await f.request('/local/antigravity', { body: { prompt: 'Run pwd please', mode: 'auto' } });
  assert.equal(res.status, 200);
  const types = res.events.map((e) => e.type);
  assert.deepEqual(types, ['local_run', 'system', 'assistant', 'user', 'stream_event', 'stream_event', 'result']);
  assert.equal(res.events[0].provider, 'antigravity');
  assert.equal(res.events[1].session_id, session);
  assert.equal(res.events[2].message.content[0].name, 'Bash');
  assert.equal(res.events[2].message.content[0].input.command, 'pwd');
  assert.equal(res.events[3].message.content[0].is_error, false);
  assert.equal(res.events[4].event.delta.text, 'Synthetic ');
  assert.equal(res.events[5].event.delta.text, 'reply.');
  assert.equal(res.events[6].result, 'Synthetic reply.');
  assert.equal(res.events[6].is_error, false);
  assert.equal(res.events[6].local_plan, 'Neon · high');
  assert.deepEqual(res.events[6].usage, { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 50 });

  const sessionsRes = await f.request('/local/antigravity/sessions', { method: 'GET' });
  assert.equal(sessionsRes.status, 200);
  assert.equal(sessionsRes.json.sessions.length, 1);
  assert.equal(sessionsRes.json.sessions[0].id, session);
  assert.equal(sessionsRes.json.sessions[0].title, 'Run pwd please');

  const histRes = await f.request(`/local/antigravity/history?id=${session}`, { method: 'GET' });
  assert.equal(histRes.status, 200);
  assert.equal(histRes.json.running, false);
  assert.deepEqual(histRes.json.messages.map((m) => m.role), ['user', 'tool', 'assistant']);
  assert.equal(histRes.json.messages[0].text, 'Run pwd please');

  const renameRes = await f.request('/local/antigravity/rename', { body: { id: session, title: 'My Antigravity Chat' } });
  assert.equal(renameRes.status, 200);
  assert.equal((await f.index())[0].title, 'My Antigravity Chat');

  // Resuming passes --conversation <session>
  const resumeRes = await f.request('/local/antigravity', { body: { sessionId: session, prompt: 'Follow up', mode: 'plan' } });
  assert.equal(resumeRes.status, 200);
  const args = f.spawns.at(-1).args;
  assert.equal(args[args.indexOf('--conversation') + 1], session);
  assert.equal(args[args.indexOf('--mode') + 1], 'plan');
});

test('enforces owner-only boundary, rejects unknown sessions, and handles stop and ENOENT cleanly', async (t) => {
  const f = await fixture(t, {
    onSpawn: (child) => {
      child.pid = undefined;
      setImmediate(() => child.emit('error', Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' })));
    },
  });
  assert.equal((await f.request('/local/antigravity', { body: { prompt: 'hi' }, headers: { origin: 'http://evil.test' } })).status, 403);
  assert.equal((await f.request('/local/antigravity', { body: { prompt: 'hi' }, headers: { 'cf-ray': '123' } })).status, 403);
  assert.equal(f.spawns.length, 0);

  assert.equal((await f.request('/local/antigravity', { body: { sessionId: session, prompt: 'unknown' } })).status, 404);

  const missingBin = await f.request('/local/antigravity', { body: { prompt: 'hello' } });
  assert.equal(missingBin.status, 200);
  assert.ok(missingBin.events.some((e) => e.type === 'local_error' && /isn't installed/.test(e.error)));
  assert.equal(missingBin.events.at(-1).is_error, true);
});

test('stop interrupts an active run and busy reports in-flight turns', async (t) => {
  let activeChild;
  const f = await fixture(t, {
    onSpawn: (child) => {
      activeChild = child;
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high' } }) + '\n');
      });
    },
  });
  const pending = f.request('/local/antigravity', { body: { prompt: 'Long task' } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.handler.busy(), 1);
  const conflict = await f.request('/local/antigravity', { body: { sessionId: session, prompt: 'Overlap' } });
  assert.equal(conflict.status, 409);

  const stopRes = await f.request('/local/antigravity/stop', { body: { sessionId: session } });
  assert.equal(stopRes.status, 200);
  assert.ok(activeChild);
  assert.deepEqual(f.killed, ['SIGINT']);

  const done = await pending;
  assert.equal(done.status, 200);
  assert.equal(f.handler.busy(), 0);
  assert.equal(f.finished.at(-1).status, 'cancelled');
});

test('maps Antigravity tool calls to Desktop step labels', () => {
  assert.deepEqual(mapAntigravityTool({ tool_name: 'view_file', tool_info: { parameters: { AbsolutePath: '/tmp/a.js' } } }), { name: 'Read', input: { file_path: '/tmp/a.js' } });
  assert.deepEqual(mapAntigravityTool({ tool_name: 'replace_file_content', tool_info: { parameters: { TargetFile: '/tmp/a.js' } } }), { name: 'Edit', input: { file_path: '/tmp/a.js' } });
  assert.deepEqual(mapAntigravityTool({ tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: '/tmp/b.js' } } }), { name: 'Write', input: { file_path: '/tmp/b.js' } });
  assert.deepEqual(mapAntigravityTool({ tool_name: 'grep_search', tool_info: { parameters: { Query: 'foo', SearchPath: '/tmp' } } }), { name: 'Grep', input: { pattern: 'foo', path: '/tmp' } });
  assert.deepEqual(mapAntigravityTool({ tool_name: 'search_web', tool_info: { parameters: { query: 'test' } } }), { name: 'WebSearch', input: { query: 'test' } });
  assert.deepEqual(mapAntigravityTool({ tool_name: 'update_steps', tool_info: { parameters: { steps: [{ title: 'One', status: 'done' }, { title: 'Two', status: 'in_progress' }] } } }), { name: 'TodoWrite', input: { todos: [{ content: 'One', status: 'completed' }, { content: 'Two', status: 'in_progress' }] } });
});

test('preserves mid-work bubbles before tools and keeps only the final reply at the end of history', async (t) => {
  const f = await fixture(t, {
    onSpawn: (child) => {
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Found the cause, fixing it now.' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/x' } } } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: session, status: 'SUCCESS', response: 'Final answer.' } }) + '\n');
        child.emit('close', 0, null);
      });
    },
  });
  const res = await f.request('/local/antigravity', { body: { prompt: 'Check x' } });
  assert.equal(res.status, 200);
  assert.equal(res.events.at(-1).result, 'Final answer.');
  const hist = await f.request(`/local/antigravity/history?id=${session}`, { method: 'GET' });
  assert.deepEqual(hist.json.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(hist.json.messages[1].text, 'Found the cause, fixing it now.');
  assert.equal(hist.json.messages.at(-1).text, 'Final answer.');
});

test('persists the real error note when a run fails after a tool call instead of blaming a restart', async (t) => {
  const f = await fixture(t, {
    onSpawn: (child) => {
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'fail' } } } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: session, status: 'ERROR', error: 'Tool permission denied.' } }) + '\n');
        child.emit('close', 1, null);
      });
    },
  });
  const res = await f.request('/local/antigravity', { body: { prompt: 'Run fail' } });
  assert.equal(res.events.at(-1).is_error, true);
  const hist = await f.request(`/local/antigravity/history?id=${session}`, { method: 'GET' });
  assert.equal(hist.json.messages.at(-1).role, 'assistant');
  assert.match(hist.json.messages.at(-1).text, /Tool permission denied/);
  assert.doesNotMatch(hist.json.messages.at(-1).text, /service restarted/);
});

test('never dumps concatenated pre-tool progress logs as the final reply when a tool aborts the turn', async (t) => {
  const f = await fixture(t, {
    onSpawn: (child) => {
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Checking files.' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/x' } } } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'Running build.' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 4, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'npm run build' }, output: 'permission check failed for unsandboxed command' } } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: session, status: 'SUCCESS', response: 'Checking files.\nRunning build.\n' } }) + '\n');
        child.emit('close', 0, null);
      });
    },
  });
  const res = await f.request('/local/antigravity', { body: { prompt: 'Ship it' } });
  assert.equal(res.events.at(-1).is_error, true);
  assert.equal(res.events.at(-1).result, '');
  const hist = await f.request(`/local/antigravity/history?id=${session}`, { method: 'GET' });
  assert.match(hist.json.messages.at(-1).text, /permission mode/);
  assert.doesNotMatch(hist.json.messages.at(-1).text, /Checking files/);
});

test('keeps only the final post-tool reply when agy result.response prepends earlier narration', async (t) => {
  const f = await fixture(t, {
    onSpawn: (child) => {
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ event: 'init', conversation_id: session, init: { model: 'gemini-4-neon-high' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Checking files.' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: '/tmp/x' } } } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'step_update', step_update: { conversation_id: session, step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: 'All fixed.' } }) + '\n');
        child.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: session, status: 'SUCCESS', response: 'Checking files.\nAll fixed.' } }) + '\n');
        child.emit('close', 0, null);
      });
    },
  });
  const res = await f.request('/local/antigravity', { body: { prompt: 'Fix x' } });
  assert.equal(res.events.at(-1).is_error, false);
  assert.equal(res.events.at(-1).result, 'All fixed.');
  const hist = await f.request(`/local/antigravity/history?id=${session}`, { method: 'GET' });
  assert.equal(hist.json.messages.at(-1).text, 'All fixed.');
});
