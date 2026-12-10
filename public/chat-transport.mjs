// Losing the response must never submit the message again. These helpers only
// consume its stream or read saved history; the server owns the running turn.
export class ChatConnectionError extends TypeError {
  constructor(message, code) {
    super(message);
    this.name = 'ChatConnectionError';
    this.code = code;
  }
}

const aborted = signal => signal?.reason ?? new DOMException('Aborted', 'AbortError');
const lost = () => new ChatConnectionError('The reply connection ended before completion.', 'CHAT_INCOMPLETE');

export async function consumeChatStream(response, { signal, onEvent = () => {}, idleMs = 45000 } = {}) {
  if (signal?.aborted) throw aborted(signal);
  if (!response.body) throw lost();
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  const next = async () => {
    if (signal?.aborted) throw aborted(signal);
    let timer, abort;
    const interrupted = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new ChatConnectionError('The reply connection stopped responding.', 'CHAT_IDLE')), idleMs);
      abort = () => reject(aborted(signal));
      signal?.addEventListener('abort', abort, { once: true });
    });
    try { return await Promise.race([reader.read(), interrupted]); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  };
  const deliver = async line => {
    if (!line.trim()) return null;
    let event;
    try { event = JSON.parse(line); } catch { throw lost(); }
    if (!event || typeof event !== 'object') throw lost();
    await onEvent(event);
    return event.type === 'result' || event.type === 'local_error' ? event : null;
  };
  try {
    for (;;) {
      const { value, done } = await next();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        const terminal = await deliver(line);
        if (terminal) return terminal;
      }
      if (done) {
        const terminal = await deliver(buffer);
        if (terminal) return terminal;
        throw lost();
      }
    }
  } finally {
    // Do not wait for an unresponsive socket's cancellation to settle.
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readChatHistory(url, { signal, timeoutMs = 10000, fetchImpl = globalThis.fetch } = {}) {
  if (signal?.aborted) throw aborted(signal);
  const controller = new AbortController();
  let timer, abort;
  const interrupted = new Promise((resolve, reject) => {
    const interrupt = reason => { controller.abort(reason); reject(reason); };
    timer = setTimeout(() => interrupt(new ChatConnectionError('The laptop did not answer in time.', 'CHAT_TIMEOUT')), timeoutMs);
    abort = () => interrupt(aborted(signal));
    signal?.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([(async () => {
      const response = await fetchImpl(url, { method: 'GET', cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw Object.assign(new Error('history ' + response.status), { status: response.status });
      return response.json();
    })(), interrupted]);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
