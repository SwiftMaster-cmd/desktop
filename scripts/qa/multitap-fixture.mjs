// The real chat surface's message box (claude-terminal.mjs) with the real ux tracker: three quick taps on a kept draft
// must select all of it (owner's Dec 20–26 "rage taps" on Message Claude were this gesture), and must not log rage.
// Three quick taps on an empty box still log rage, so real frustration stays visible.
import { mountChatSurface } from '/claude-terminal.mjs';
import { createTracker } from '/ux-tracker.mjs';
const r = window.__multitap = { errors: [] };
addEventListener('error', (e) => r.errors.push(e.message));
addEventListener('unhandledrejection', (e) => r.errors.push(String(e.reason)));
const realFetch = globalThis.fetch, json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
const wait = (ms) => new Promise((res) => setTimeout(res, ms));
globalThis.fetch = async (url, o) => {
  url = String(url);
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url === '/local/status') return json({ available: true, version: 'fixture', terminals: [] });
  if (url === '/local/update-status') return json({ bootBuildId: 'fixture' });
  if (url.startsWith('/local/claude/history')) return json({ messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'Hello.' }], running: false });
  if (url.endsWith('/sessions')) return json({ sessions: [] });
  return json({});
};
try {
  const ui = mountChatSurface({ root: document.getElementById('mt-fixture'), provider: 'claude', sessionId: '33333333-3333-4333-8333-333333333333', onIdentity() {}, onProvider() {}, onSession() {}, onNew() {}, isAnyWorking: () => false });
  r.step = 'mount@' + Math.round(performance.now()); ui.show(); await wait(400);
  const box = document.querySelector('#mt-fixture textarea.ct-input');
  if (!box) throw new Error('no message box in the real chat');
  r.label = box.getAttribute('aria-label'); r.marked = box.dataset.multitap === 'select';
  // a fresh real tracker per phase; its own rage list once stopped
  let sent = [], tr;
  const track = () => { sent = []; tr = createTracker({ getScreen: () => 'claude', flushMs: 60000, send: async (b) => (sent.push(b), 200) }); };
  const rages = async () => { r.step = 'flush@' + Math.round(performance.now()); await Promise.race([tr.stop(), wait(800)]); return sent.map((x) => x.value).flatMap((b) => b.e.filter((e) => e[1] === 'r').map((e) => b.i[e[2]])); };
  track();
  const triple = async () => { for (let k = 0; k < 3; k++) { box.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); await wait(130); } await wait(30); };
  // 1) a kept draft, caret at the end, three taps ~130ms apart (the owner's rhythm)
  box.value = 'yesterday\'s draft that should go'; box.oninput?.(); box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  r.step = 'triple@' + Math.round(performance.now()); await triple();
  r.selStart = box.selectionStart; r.selEnd = box.selectionEnd; r.len = box.value.length;
  r.rageWithDraft = (await rages()).length;
  // 2) typing replaces the whole selection in one go
  box.setRangeText('new', box.selectionStart, box.selectionEnd, 'end'); r.after = box.value;
  // 3) empty box: three taps do nothing, so they still count as rage
  box.value = ''; box.oninput?.(); await wait(1100); track();
  await triple(); r.rageEmpty = (await rages()).length;
  // 4) two taps on a draft leave the caret alone (a double tap is the browser's word select)
  box.value = 'two taps only'; box.oninput?.(); box.setSelectionRange(4, 4); await wait(1100);
  for (let k = 0; k < 2; k++) { box.dispatchEvent(new MouseEvent('click', { bubbles: true })); await wait(130); }
  r.twoTapSel = [box.selectionStart, box.selectionEnd];
  box.value = 'yesterday\'s draft that should go'; box.oninput?.(); box.setSelectionRange(0, box.value.length); // screenshot: selected draft
} catch (e) { r.errors.push(String(e)); }
r.done = true;
