// Synthetic: mount the real chat screen with health / money / next-up data, then move the island deck and open a glance.
import { mountClaudeTerminal } from '/claude-terminal.mjs';
const r = window.__deck = { errors: [] };
addEventListener('error', e => r.errors.push(e.message));
addEventListener('unhandledrejection', e => r.errors.push(String(e.reason)));
const realFetch = globalThis.fetch, now = Date.now(), sec = Math.floor(now / 1000);
const json = d => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
const day = (i) => new Date(now - (6 - i) * 864e5).toISOString().slice(0, 10);
globalThis.fetch = async (url, o) => { url = String(url);
  if (url.includes('/local/health/api/summary')) return json({ ring: { source: 'watch', steps: 15586, hrAvg: 78, spo2: 95, syncedAt: sec - 600, stale: false }, sleep: { source: 'watch', start: sec - 30000, end: sec - 21480, asleepMin: 142, stale: false } });
  if (url.includes('/local/health/api/week')) return json({ days: [0, 1, 2, 3, 4, 5, 6].map(i => ({ date: day(i), sleepMin: i > 3 ? 300 + i * 20 : null, steps: i > 3 ? 9000 + i * 900 : null })) });
  if (url.includes('/local/notify/glance')) return json({ next: { start: new Date(now + 20 * 3600e3).toISOString(), end: new Date(now + 29 * 3600e3).toISOString(), ot: true, now: false }, upcoming: [{ at: new Date(now + 3 * 3600e3).toISOString(), title: 'Wind down', body: 'Bed at 1:00 AM' }], ot: { done: 2, total: 4, next: day(6) },
    money: { syncedAt: now - 38 * 3600e3, stale: true, caps: { week: 125, day: 18, gas: 200, food: 400, other: 100, betting: 0 }, today: 0, week: 113, days: [20, 30, 0, 40, 23, null, null], month: { gas: 120, food: 260, other: 168, vaping: 44, betting: 0 }, recent: [{ at: now - 4e7, what: "Casey's", amount: 23, kind: 'gas' }] } });
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url.includes('/door/')) return json({ guests: [], pending: [] });
  return json({ tasks: [], sessions: [], messages: [], available: true, me: 'owner', names: { owner: 'Bossman' }, presence: {} }); };
localStorage.clear();
globalThis.EventSource = class { close() {} };
const ui = mountClaudeTerminal({ toast() {}, root: document.querySelector('#claude-screen') });
ui.setView('claude');
const shown = () => [...document.querySelectorAll('.ct-island .ct-isl-mu:not(.is-off)')].map(c => `${c.dataset.k || 'music'}:${c.querySelector('.ct-isl-mu-t')?.textContent || ''}`);
r.trace = []; const tr = setInterval(() => r.trace.push(shown().join('|') + ' ready=' + [...document.querySelectorAll('.ct-isl-gl')].map(c => c.dataset.ready || 0).join('')), 250); setTimeout(() => clearInterval(tr), 2000);
setTimeout(() => {
  r.first = shown(); r.dots = document.querySelectorAll('.ct-isl-dots i').length;
  document.querySelector('.ct-island').dispatchEvent(new WheelEvent('wheel', { deltaX: 60, bubbles: true }));
  r.afterSwipe = shown();
  document.querySelector('.ct-isl-gl:not(.is-off) .ct-isl-mu-main')?.click();
  setTimeout(() => { const d = document.querySelector('.ct-glance-dock'); r.sheet = d?.dataset.k || null; r.sheetFrame = !!d?.querySelector('iframe');
    r.sheetTitle = /kit\.title\("Money"/.test(d?.querySelector('.ct-view-src')?.content.textContent || '') ? 'Money' : null; r.sheetH = Math.round(d?.querySelector('iframe')?.getBoundingClientRect().height || 0); r.scrim = !!document.querySelector('.ct-music-scrim.on');
    document.querySelector('.ct-music-scrim')?.click(); setTimeout(() => { r.closed = !document.querySelector('.ct-glance-dock'); }, 400); }, 900);
}, 900);
