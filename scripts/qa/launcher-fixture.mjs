// The real launcher markup: index.html's sidebar + bottom bar, drawn with the app's own icons and bottom-navigation module.
// No copied SVG here: if the app still draws the four squares anywhere a launcher lives, this fails.
import { icon } from '/icons.mjs';
import { mountBottomNavigation } from '/bottom-navigation.mjs';
const r = window.__launcher = { errors: [] };
addEventListener('error', (e) => r.errors.push(e.message));
try {
  const html = await (await fetch('/index.html')).text(), doc = new DOMParser().parseFromString(html, 'text/html');
  const host = document.getElementById('launcher-fixture');
  host.append(doc.querySelector('#sidebar'), doc.querySelector('#mobile-nav'), Object.assign(document.createElement('div'), { id: 'bottom-bar-customizer', hidden: true }));
  for (const el of host.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
  const nav = mountBottomNavigation({ getTools: () => [{ view: 'notes', name: 'Notes', icon: 'note' }, { view: 'music', name: 'Music', icon: 'music' }], icon, toast() {} });
  (nav?.render ?? (() => {}))('home', []);
  document.getElementById('mobile-nav').hidden = false;
  // the app's own marks (splash on every open, sign-in, sidebar brand) and the splash app.mjs redraws on a slow start
  const app = await (await fetch('/app.mjs')).text();
  r.marks = ['.splash-mark', '.brand-symbol', '.mini-mark'].flatMap((q) => [...doc.querySelectorAll(q), ...host.querySelectorAll(q)].map((m) => ({ q, orb: m.querySelectorAll('circle').length >= 2, text: m.textContent.trim() })));
  r.squareGlyph = /\u25A6|▦/.test(html) || /\u25A6|▦/.test(app);
  const launchers = [...host.querySelectorAll('[data-view="tools"]')];
  r.launchers = launchers.map((b) => ({ where: b.closest('#mobile-nav') ? 'bottom bar' : 'sidebar', rects: b.querySelectorAll('svg rect').length, circles: b.querySelectorAll('svg circle').length, h: b.querySelector('svg')?.getBoundingClientRect().height ?? 0 }));
} catch (e) { r.errors.push(String(e)); }
r.done = true;
