// Synthetic requests only: exercise the real shared chat surface without starting assistants.
import { mountChatSurface } from '/claude-terminal.mjs';

const provider = document.body.dataset.scenario.split('-')[2];
const unaccepted = document.body.dataset.scenario.endsWith('unaccepted');
const foreground = provider === 'codex';
const taskIdentity = provider === 'claude' && !unaccepted;
const id = '11111111-1111-4111-8111-111111111111';
const api = { claude: '/local/claude', codex: '/local/codexchat', together: '/local/together' }[provider];
const result = window.__chatRecovery = { posts: 0, stops: 0, gets: 0, concurrent: 0, maxConcurrent: 0, cancelled: 0, keptPartial: false, busyWhileRecovering: false, errors: [] };
addEventListener('error', e => result.errors.push(e.message));
addEventListener('unhandledrejection', e => result.errors.push(String(e.reason)));
const realFetch = globalThis.fetch, realMedia = globalThis.matchMedia;
globalThis.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: true } : realMedia(query);
let hidden = false, activeGets = 0;
Object.defineProperty(document, 'hidden', { get: () => hidden });
Object.defineProperty(document, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
globalThis.fetch = async (url, options = {}) => {
  url = String(url);
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, options);
  if (url === '/local/status') return json({ available: true, version: 'fixture', terminals: [] });
  if (url === '/local/update-status') return json({ bootBuildId: 'fixture' });
  if (url === '/local/agents/tasks') return json({ tasks: [{ id: 'fixture-run', runId: 'fixture-run', provider, sessionId: id }] });
  if (url.endsWith('/sessions')) return json({ sessions: [] });
  if (url === api + '/stop') { result.stops++; return json({ ok: true }); }
  if (url === api && options.method === 'POST') {
    result.posts++;
    if (unaccepted) throw new TypeError('Synthetic failure before acceptance');
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      start(controller) {
        const events = [{ type: 'local_run', runId: 'fixture-run' }];
        if (!taskIdentity) events.push({ type: 'system', session_id: id });
        events.push({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Saved partial reply.' } } });
        controller.enqueue(enc.encode(events.map(e => JSON.stringify(e) + '\n').join('')));
        if (!foreground) controller.close(); // EOF without result must recover, never finish silently.
      },
      cancel() { result.cancelled++; },
    }));
  }
  if (url.startsWith(api + '/history')) {
    if (!result.posts) return json({ messages: [], running: false });
    result.gets++; activeGets++; result.maxConcurrent = Math.max(result.maxConcurrent, activeGets);
    try {
      await wait(80);
      if (unaccepted) return json({ messages: [], running: false });
      result.keptPartial ||= document.querySelector('.ct-log').textContent.includes('Saved partial reply.');
      result.busyWhileRecovering ||= ui.isWorking();
      if (result.gets === 1) throw new TypeError('Synthetic temporary network loss');
      if (provider === 'together' && result.gets === 2) return json({ messages: [], running: true });
      return json({ messages: [{ role: 'user', text: 'One requested message' }, { role: 'assistant', text: 'Recovered reply from the laptop.' }], running: false });
    } finally { activeGets--; }
  }
  return json({});
};
let ui;
ui = mountChatSurface({ root: document.getElementById('chat-fixture'), provider, sessionId: taskIdentity ? null : id,
  onIdentity() {}, onProvider() {}, onSession() {}, onNew() {}, isAnyWorking: () => ui?.isWorking() ?? false });
ui.show();
await wait(60);
ui.send('One requested message');
if (foreground) {
  // A quick glance away with the stream still live keeps it attached (no needless reconnect)...
  await wait(70); hidden = true; document.dispatchEvent(new Event('visibilitychange'));
  await wait(50); hidden = false; document.dispatchEvent(new Event('visibilitychange'));
  await wait(30); if (result.cancelled) result.errors.push('a 50 ms glance away detached a live stream');
  // ...while being away ≥3 s (phones freeze background streams) re-attaches and recovers from the laptop.
  hidden = true; document.dispatchEvent(new Event('visibilitychange'));
  await wait(3100); hidden = false; document.dispatchEvent(new Event('visibilitychange'));
}
await wait(320);
if (!unaccepted) {
// Real retry/online handlers race one slow reconciliation; it must remain one GET.
document.querySelector('.ct-conn-retry').click();
dispatchEvent(new Event('online')); dispatchEvent(new Event('online'));
document.querySelector('.ct-conn-retry').click();
await wait(160);
if (provider === 'together') {
  result.keptLaggingPreview = ui.isWorking() && document.querySelector('.ct-log').textContent.includes('Saved partial reply.');
  dispatchEvent(new Event('online')); await wait(120);
}
}
result.done = !ui.isWorking();
