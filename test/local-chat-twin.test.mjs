import test from 'node:test';
import assert from 'node:assert/strict';
import { routes } from '../twin/fixtures.mjs';

async function call(path, method = 'GET', body, signal) {
  const url = new URL(path, 'http://demo.invalid');
  for (const [pattern, handler] of routes) {
    const m = typeof pattern === 'string' ? pattern === url.pathname ? [] : null : url.pathname.match(pattern);
    if (m) {
      const value = await handler({ method, url, body, signal, params: m.slice(1) });
      if (value !== undefined) return value instanceof Response ? value : Response.json(value);
    }
  }
  throw new Error('Missing fixture route');
}
async function readEvents(response) {
  const text = await response.text();
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('Local twin streams and saves a separate resumable conversation with rename', async () => {
  const response = await call('/local/ollama', 'POST', { prompt: 'Help me think through an idea.' });
  assert.equal(response.headers.get('content-type'), 'application/x-ndjson');
  const events = await readEvents(response), id = events.find(x => x.type === 'system').session_id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  const streamed = events.filter(x => x.type === 'stream_event').map(x => x.event.delta.text).join('');
  assert.ok(streamed.includes('Local AI'));
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).result, streamed);
  assert.equal(events.some(x => x.type === 'assistant' && x.message?.content?.some(b => b.type === 'tool_use')), false);
  const history = await (await call('/local/ollama/history?id=' + id)).json();
  assert.equal(history.running, false);
  assert.deepEqual(history.messages.map(x => x.role), ['user', 'assistant']);
  assert.equal(history.messages[1].text, streamed);
  const claude = await (await call('/local/claude/sessions')).json();
  assert.equal(claude.sessions.some(x => x.id === id), false);
  assert.equal((await call('/local/ollama/rename', 'POST', { id, title: 'Local idea' })).status, 200);
  const sessions = await (await call('/local/ollama/sessions')).json();
  assert.equal(sessions.sessions.find(x => x.id === id).title, 'Local idea');
});

test('Local twin Stop targets an in-flight answer and leaves its history available', async () => {
  const response = await call('/local/ollama', 'POST', { prompt: 'An answer to stop.' });
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const first = JSON.parse(decoder.decode((await reader.read()).value));
  const second = JSON.parse(decoder.decode((await reader.read()).value));
  assert.equal(first.type, 'local_run');
  assert.equal(second.type, 'system');
  const id = second.session_id;
  assert.equal((await (await call('/local/ollama/history?id=' + id)).json()).running, true);
  await call('/local/ollama/stop', 'POST', { runId: first.runId });
  let rest = '';
  while (true) { const { done, value } = await reader.read(); if (done) break; rest += decoder.decode(value); }
  const events = rest.trim().split('\n').map(line => JSON.parse(line));
  assert.ok(events.some(x => x.type === 'local_error' && x.error === 'Stopped.'));
  assert.equal(events.at(-1).type, 'result');
  const history = await (await call('/local/ollama/history?id=' + id)).json();
  assert.equal(history.running, false);
  assert.equal(history.messages[0].text, 'An answer to stop.');
});
