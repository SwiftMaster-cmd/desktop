// The real mobile shell (mobile.mjs) with a simulated phone keyboard: open it, then close it the ways phones and kiosk
// web views report it (a window resize only, or no event at all). The app must never stay squeezed with keyboard-open.
const r = window.__kb = { errors: [], steps: [] };
addEventListener('error', (e) => r.errors.push(e.message));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
try {
  const vv = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1 });
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  const html = await (await fetch('/index.html')).text(), doc = new DOMParser().parseFromString(html, 'text/html');
  const host = document.getElementById('kb-fixture');
  for (const id of ['mobile-nav', 'allow-zoom', 'install-app', 'install-help', 'settings-mobile-preview']) host.append(doc.getElementById(id) ?? Object.assign(document.createElement(id === 'allow-zoom' ? 'input' : 'div'), { id }));
  if (!document.getElementById('bottom-bar-customizer')) host.append(Object.assign(document.createElement('div'), { id: 'bottom-bar-customizer', hidden: true }));
  const { mountMobileShell } = await import('/mobile.mjs');
  const { icon } = await import('/icons.mjs');
  mountMobileShell({ getTools: () => [], icon, toast() {} });
  const box = document.getElementById('kb-box'), full = innerHeight;
  const state = (step) => r.steps.push({ step, open: document.body.classList.contains('keyboard-open'), vh: document.documentElement.style.getPropertyValue('--visible-height') });
  // 1) tap the box, keyboard opens (visual viewport shrinks)
  box.focus(); vv.height = full - 320; vv.dispatchEvent(new Event('resize')); await wait(30); state('open');
  // 2) keyboard closed with the back button: focus stays, the web view only fires a window resize
  vv.height = full; dispatchEvent(new Event('resize')); await wait(30); state('closed-window-resize');
  // 3) open again, then the keyboard closes with no event at all (some kiosk web views)
  vv.height = full - 320; vv.dispatchEvent(new Event('resize')); await wait(30); state('reopen');
  vv.height = full; await wait(600); state('closed-no-event');
} catch (e) { r.errors.push(String(e)); }
r.done = true;
