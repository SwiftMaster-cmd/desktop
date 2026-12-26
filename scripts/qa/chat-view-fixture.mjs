// The real chat surface showing a saved reply with a board view, then a tile and the (i) tapped inside the real frame.
// Nothing about the chat DOM or its frame messages is copied here; only the history request is answered locally.
// The sandbox attribute is dropped so the fixture can reach into the frame to tap; everything else is the app's own code.
import { mountChatSurface } from '/claude-terminal.mjs';
import { boardReply } from '/fixtures/kit-render-replies.mjs';
const r = window.__chatView = { errors: [] };
addEventListener('error', (e) => r.errors.push(e.message));
addEventListener('unhandledrejection', (e) => r.errors.push(String(e.reason)));
const setAttr = Element.prototype.setAttribute;
Element.prototype.setAttribute = function (k, v) { if (this instanceof HTMLIFrameElement && k === 'sandbox') return; return setAttr.call(this, k, v); };
const realFetch = globalThis.fetch, json = (d) => new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json' } });
const id = '22222222-2222-4222-8222-222222222222', wait = (ms) => new Promise((res) => setTimeout(res, ms));
const reply = 'Opening sentence.\n\n```view\n' + boardReply + '\n```';
globalThis.fetch = async (url, o) => {
  url = String(url);
  if (!url.startsWith('/local/') && !url.startsWith('/coop/')) return realFetch(url, o);
  if (url === '/local/status') return json({ available: true, version: 'fixture', terminals: [] });
  if (url === '/local/update-status') return json({ bootBuildId: 'fixture' });
  if (url.startsWith('/local/claude/history')) return json({ messages: [{ role: 'user', text: 'Show the board' }, { role: 'assistant', text: reply }], running: false });
  if (url.endsWith('/sessions')) return json({ sessions: [] });
  return json({});
};
// Is this element really on screen: laid out, not hidden by any ancestor, and the topmost thing at its centre.
const shown = (el) => { if (!el) return false; const b = el.getBoundingClientRect(); if (b.width < 40 || b.height < 40) return false;
  for (let n = el; n && n !== document; n = n.parentNode) if (n.nodeType === 1 && getComputedStyle(n).display === 'none') return false;
  const x = Math.min(innerWidth - 2, b.left + b.width / 2), y = Math.min(innerHeight - 2, Math.max(1, b.top + Math.min(b.height / 2, 60)));
  return document.elementFromPoint(x, y) === el; };
try {
  const ui = mountChatSurface({ root: document.getElementById('chat-fixture'), provider: 'claude', sessionId: id, onIdentity() {}, onProvider() {}, onSession() {}, onNew() {}, isAnyWorking: () => false });
  ui.show();
  let f; for (let k = 0; k < 40 && !(f = document.querySelector('.ct-view-frame'))?.contentDocument?.querySelector('.k-tile'); k++) await wait(50);
  r.mounted = !!f; r.inText = !!f?.closest('.ct-assistant .ct-text .ct-view');
  const d = f?.contentDocument;
  if (d?.querySelector('.k-tile')) {
    r.closedShown = shown(f);
    d.querySelectorAll('.k-tile')[1].click(); await wait(450);
    const on = d.querySelector('.k-tile.on, .k-tile[aria-expanded="true"]');
    r.tileOpen = !!on; r.tileShown = shown(f); r.tileText = d.body.innerText.includes('All checks passed.');
    on?.click(); await wait(300);
    const info = d.querySelector('.k-info');
    if (info) { info.click(); await wait(450); r.infoShown = shown(f); r.infoText = d.body.innerText.includes('The preview is ready.'); }
  }
} catch (e) { r.errors.push(String(e)); }
r.done = true;
