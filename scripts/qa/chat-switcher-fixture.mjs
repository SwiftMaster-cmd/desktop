// Synthetic: mount the real chat screen, open the assistant switcher beside the message box, pick one.
import { mountClaudeTerminal } from '/claude-terminal.mjs';
const r = window.__switcher = { errors: [] };
addEventListener('error', e => r.errors.push(e.message));
addEventListener('unhandledrejection', e => r.errors.push(String(e.reason)));
const realFetch = globalThis.fetch;
const json = d => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, o) => { url = String(url); if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o); if (url.includes('/door/')) return json({ guests: [], pending: [] }); return json({ tasks: [], sessions: [], messages: [], available: true, me: 'owner', names: { owner: 'Bossman' }, presence: {} }); };
localStorage.clear();
globalThis.EventSource = class { close() {} };
const ui = mountClaudeTerminal({ toast() {}, root: document.querySelector('#claude-screen') });
ui.setView('claude');
const pick = () => document.querySelector('.ct-switch-btn');
setTimeout(() => {
  r.inCompose = !!pick()?.closest('.ct-compose-row');
  r.closedHidden = document.querySelector('.ct-switch-pop')?.hidden === true;
  pick()?.click();
  r.openShown = document.querySelector('.ct-switch-pop')?.hidden === false;
  r.beads = document.querySelectorAll('.ct-switch-pop .ct-bead').length;
  r.order = [...document.querySelectorAll('.ct-switch-pop .ct-bead')].map(b => b.dataset.id);
  if (document.body.dataset.scenario === 'chat-switcher-pick') {
    document.querySelector('.ct-switch-pop .ct-bead[data-id=people]')?.click();
    setTimeout(() => { r.afterHidden = document.querySelector('.ct-switch-pop').hidden; r.afterId = pick()?.dataset.id; r.peopleSeat = !!pick()?.closest('.pc-compose'); }, 250);
  }
}, 400);
