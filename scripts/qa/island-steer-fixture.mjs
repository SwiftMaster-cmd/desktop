// Synthetic: mount the real chat screen, start a Claude reply that keeps streaming, then type while it works.
// Typed text must steer the running reply (POST /local/claude/steer, no stop), and the island shows a working card until the reply ends.
import { mountClaudeTerminal } from '/claude-terminal.mjs';
const r = window.__steer = { errors: [], steer: [], stop: 0 };
addEventListener('error', e => r.errors.push(e.message));
addEventListener('unhandledrejection', e => r.errors.push(String(e.reason)));
const realFetch = globalThis.fetch, enc = new TextEncoder();
const json = d => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
let pipe; const line = (o) => pipe.enqueue(enc.encode(JSON.stringify(o) + '\n'));
const SID = '11111111-2222-3333-4444-555555555555';
globalThis.fetch = async (url, o) => { url = String(url);
  if (url === '/local/claude' && o?.method === 'POST') return new Response(new ReadableStream({ start(c) { pipe = c; line({ type: 'local_run', runId: 'run-1', provider: 'claude' }); line({ type: 'system', subtype: 'init', session_id: SID });
    line({ type: 'assistant', session_id: SID, message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/x/island.mjs' } }] } }); } }), { headers: { 'content-type': 'application/x-ndjson' } });
  if (url === '/local/claude/steer') { r.steer.push(JSON.parse(o.body)); return json({ ok: true }); }
  if (url === '/local/claude/stop') { r.stop++; return json({ ok: true }); }
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url.includes('/door/')) return json({ guests: [], pending: [] });
  return json({ tasks: [], sessions: [], messages: [], available: true, me: 'owner', names: { owner: 'Bossman' }, presence: {} }); };
localStorage.clear();
globalThis.EventSource = class { close() {} };
const ui = mountClaudeTerminal({ toast(m) { r.toast = m; }, root: document.querySelector('#claude-screen') });
ui.setView('claude');
const $ = (s) => document.querySelector(s), shown = () => [...document.querySelectorAll('.ct-island .ct-isl-mu:not(.is-off)')].map(c => c.dataset.k || 'music');
const type = (v) => { const i = $('.ct-input'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
setTimeout(() => {
  type('Build the island'); $('.ct-compose').requestSubmit();
  setTimeout(() => {
    r.during = shown(); r.workText = $('.ct-isl-gl[data-k=work] .ct-isl-mu-t')?.textContent || ''; r.workTime = $('.ct-isl-time')?.textContent || '';
    r.statusShown = getComputedStyle($('.ct-dock-status')).display !== 'none' && $('.ct-dock-status').classList.contains('is-on');
    type('also add tests'); r.sendWhileTyped = $('.ct-send').getAttribute('aria-label');
    $('.ct-compose').requestSubmit();
    setTimeout(() => {
      r.bubble = $('.ct-steer')?.textContent || ''; r.inputAfter = $('.ct-input').value; r.sendEmpty = $('.ct-send').getAttribute('aria-label');
      line({ type: 'assistant', session_id: SID, message: { content: [{ type: 'text', text: 'Done, with tests.' }] } });
      line({ type: 'result', subtype: 'success', session_id: SID, result: 'Done, with tests.' }); pipe.close();
      setTimeout(() => { r.after = shown(); r.done = true; }, 1200);
    }, 500);
  }, 1500);
}, 900);
