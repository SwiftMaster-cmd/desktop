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
  // 4) Android / kiosk web view: the page itself shrinks with the keyboard, and typing fires visual-viewport scrolls.
  //    The app must leave the layout alone (squeezing again pushed the box to the top and flashed on every key).
  box.focus(); Object.defineProperty(window, 'innerHeight', { value: full - 320, configurable: true }); vv.height = full - 320;
  dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('resize'));
  let writes = 0; new MutationObserver((l) => { writes += l.length; }).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] }); new MutationObserver((l) => { writes += l.length; }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  for (let i = 0; i < 8; i++) { vv.offsetTop = i * 3; vv.dispatchEvent(new Event('scroll')); await wait(5); }
  await wait(30); state('android-typing'); r.androidWrites = writes;
  // 5) Focusing the box scrolls a container the user can't scroll (overflow:hidden) to bring the box into view. After the
  //    keyboard closes it must come back down, or the box stays up with no way to scroll back (Dec 26 report).
  box.blur(); Object.defineProperty(window, 'innerHeight', { value: full, configurable: true }); vv.height = full; vv.offsetTop = 0; dispatchEvent(new Event('resize')); await wait(30);
  const wrap = document.getElementById('kb-wrap'), field = document.getElementById('kb-box2');
  field.focus(); vv.height = full - 320; vv.dispatchEvent(new Event('resize')); wrap.scrollTop = 240; await wait(30);
  r.pushed = wrap.scrollTop;
  vv.height = full; vv.dispatchEvent(new Event('resize')); await wait(30); r.afterClose = wrap.scrollTop; // back button: focus stays
  field.focus(); vv.height = full - 320; vv.dispatchEvent(new Event('resize')); wrap.scrollTop = 240; await wait(30);
  let outs = 0; document.addEventListener('focusout', () => outs++);
  field.blur(); if (!outs) document.dispatchEvent(new FocusEvent('focusout')); // headless windows without focus skip the event phones fire
  await wait(60); r.afterBlur = wrap.scrollTop; // Send / tap away
} catch (e) { r.errors.push(String(e)); }
r.done = true;
