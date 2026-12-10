import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatConnectionError, consumeChatStream, readChatHistory } from '../public/chat-transport.mjs';

const bytes = text => new TextEncoder().encode(text);
const fixture = (start = () => {}) => {
  let cancelled = 0;
  const body = new ReadableStream({ start, cancel() { cancelled++; } });
  return { response: { body }, cancelled: () => cancelled };
};

test('a completed result ends promptly even if the socket never closes', async () => {
  const f = fixture(c => c.enqueue(bytes('{"type":"result","result":"Saved reply"}\n'))), events = [];
  const terminal = await consumeChatStream(f.response, { onEvent: e => events.push(e), idleMs: 100 });
  assert.equal(terminal.result, 'Saved reply');
  assert.deepEqual(events, [terminal]);
  assert.equal(f.cancelled(), 1);
  assert.equal(f.response.body.locked, false);
});

test('a truncated stream keeps delivered text but reports a lost connection', async () => {
  const f = fixture(c => { c.enqueue(bytes('{"type":"stream_event","text":"Already received"}\n')); c.close(); }), events = [];
  await assert.rejects(consumeChatStream(f.response, { onEvent: e => events.push(e) }), error => error instanceof TypeError && error.code === 'CHAT_INCOMPLETE');
  assert.equal(events[0].text, 'Already received');
  assert.equal(events.length, 1);
  assert.equal(f.response.body.locked, false);
});

test('a stalled read times out and cancels the reader without submitting anything', async () => {
  const f = fixture();
  await assert.rejects(consumeChatStream(f.response, { idleMs: 20 }), error => error instanceof ChatConnectionError && error.code === 'CHAT_IDLE');
  assert.equal(f.cancelled(), 1);
  assert.equal(f.response.body.locked, false);
});

test('explicit Stop or transport detachment interrupts a pending read', async () => {
  for (const reason of [undefined, new ChatConnectionError('Resuming from saved history.', 'CHAT_RESUME')]) {
    const f = fixture(), controller = new AbortController();
    const result = consumeChatStream(f.response, { signal: controller.signal, idleMs: 1000 });
    controller.abort(reason);
    await assert.rejects(result, error => reason ? error === reason : error.name === 'AbortError');
    assert.equal(f.cancelled(), 1);
    assert.equal(f.response.body.locked, false);
  }
});

test('split UTF-8, partial records, heartbeats and a terminal record without a newline are decoded once', async () => {
  const all = bytes('\n{"type":"local_ping"}\n{"type":"stream_event","text":"👋 café"}\n{"type":"result","result":"✓"}');
  const f = fixture(c => { for (const byte of all) c.enqueue(new Uint8Array([byte])); c.close(); }), events = [];
  const result = await consumeChatStream(f.response, { onEvent: e => events.push(e) });
  assert.equal(result.result, '✓');
  assert.deepEqual(events.map(e => e.type), ['local_ping', 'stream_event', 'result']);
  assert.equal(events[1].text, '👋 café');
});

test('an explicit provider error is terminal and preserves the error event', async () => {
  const f = fixture(c => c.enqueue(bytes('{"type":"local_error","error":"Provider unavailable"}\n')));
  assert.deepEqual(await consumeChatStream(f.response), { type: 'local_error', error: 'Provider unavailable' });
});

test('an invalid or empty stream is never counted as a completed reply', async () => {
  for (const text of ['', '{truncated', '{}\n']) {
    const f = fixture(c => { if (text) c.enqueue(bytes(text)); c.close(); });
    await assert.rejects(consumeChatStream(f.response), error => error.code === 'CHAT_INCOMPLETE');
  }
});

test('history recovery only reads and propagates HTTP status for connection feedback', async () => {
  const calls = [], fetchImpl = async (url, options) => { calls.push({ url, options }); return { ok: false, status: 503 }; };
  await assert.rejects(readChatHistory('/local/claude/history?id=saved', { fetchImpl }), error => error.status === 503);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.body, undefined);
});

test('history timeout bounds both a stuck fetch and a stuck JSON response', async () => {
  for (const bodyStalls of [false, true]) {
    let signal;
    const fetchImpl = async (url, options) => {
      signal = options.signal;
      if (!bodyStalls) return new Promise(() => {});
      return { ok: true, json: () => new Promise(() => {}) };
    };
    await assert.rejects(readChatHistory('/local/claude/history?id=saved', { fetchImpl, timeoutMs: 20 }), error => error.code === 'CHAT_TIMEOUT');
    assert.equal(signal.aborted, true);
  }
});

test('history cancellation discards late data and recovery never repeats the message POST', async () => {
  const controller = new AbortController(), calls = [];
  let resolve;
  const fetchImpl = (url, options) => { calls.push(options.method); return new Promise(r => { resolve = r; }); };
  const pending = readChatHistory('/local/together/history?id=saved', { fetchImpl, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.name === 'AbortError');
  resolve({ ok: true, json: async () => ({ messages: [{ text: 'Late reply' }] }) });
  const result = await readChatHistory('/local/together/history?id=saved', { fetchImpl: async (url, options) => {
    calls.push(options.method);
    return { ok: true, json: async () => ({ messages: [{ text: 'Recovered reply' }], running: false }) };
  } });
  assert.equal(result.messages[0].text, 'Recovered reply');
  assert.deepEqual(calls, ['GET', 'GET']);
});
