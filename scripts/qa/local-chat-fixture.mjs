// Browser-only QA: real chat controllers, invented responses, no connected services.
import { mountClaudeTerminal } from '/claude-terminal.mjs';
import { routes } from '/fixtures.mjs';

const requests = [], errors = [], notices = [];
const realFetch = globalThis.fetch.bind(globalThis), realMedia = globalThis.matchMedia.bind(globalThis);
const json = (value, status = 200) => Response.json(value, { status });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const until = async (check, label) => {
  const end = Date.now() + 10000;
  while (Date.now() < end) { if (check()) return; await wait(25); }
  throw new Error('Timed out: ' + label);
};
addEventListener('error', event => errors.push(event.message));
addEventListener('unhandledrejection', event => errors.push(String(event.reason)));
globalThis.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: true } : realMedia(query);
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin !== location.origin) return json({ error: 'External requests disabled in QA.' }, 503);
  if (!/^\/(local|api|coop)\//.test(url.pathname)) return realFetch(input, options);
  const method = options.method ?? input?.method ?? 'GET';
  let body = options.body;
  try { if (typeof body === 'string') body = JSON.parse(body); } catch {}
  requests.push({ path: url.pathname, search: url.search, method, body });
  for (const [pattern, handler] of routes) {
    const match = typeof pattern === 'string' ? pattern === url.pathname ? [] : null : url.pathname.match(pattern);
    if (!match) continue;
    const value = await handler({ method, url, body, signal: options.signal, params: match.slice(1) });
    if (value !== undefined) return value instanceof Response ? value : json(value);
  }
  return json({});
};

const root = document.getElementById('claude-screen');
let ui;
const outcome = { width: innerWidth, passed: [], errors: [] };
const check = (name, test) => { test(); outcome.passed.push(name); };
try {
  localStorage.clear();
  localStorage.setItem('ct.tab', 'local');
  localStorage.setItem('ct.mode', 'bypassPermissions'); // Local must not inherit an agent permission claim.
  ui = mountClaudeTerminal({ root, toast: text => notices.push(text) });
  ui.setView('claude');
  await until(() => root.querySelector('[data-chat="local"] .ct-solo-name'), 'Local welcome');
  const local = root.querySelector('[data-chat="local"]');
  await wait(40);
  document.activeElement?.blur();
  check('five provider controls', () => {
    const tabs = [...root.querySelectorAll('.ct-seg .ct-bead')];
    assert(tabs.length === 5, 'Expected five dock controls');
    assert(tabs.map(tab => tab.dataset.id).join(',') === 'claude,codex,together,local,terminal', 'Unexpected dock order');
    assert(root.querySelector('.ct-bead[data-id="local"]').getAttribute('aria-selected') === 'true', 'Local tab not selected');
  });
  check('Local identity and capabilities', () => {
    assert(local.querySelector('.ct-solo-name').textContent === 'Local AI', 'Wrong Local welcome name');
    assert(local.querySelector('.ct-solo.ct-v-local .ct-solo-ico svg rect'), 'Local welcome is not using its chip icon');
    assert(!/repo|Desktop notes|Review my changes/.test(local.querySelector('.ct-solo').textContent), 'Local welcome claims file or repository access');
    assert(local.querySelector('.ct-mode-tag').hidden, 'Local displays a permission badge');
    assert(local.querySelector('.ct-top').dataset.danger === 'false', 'Local top button inherits full-access styling');
    assert(!/Full access|~/.test(local.querySelector('.ct-settings-peek').textContent), 'Local settings claim permissions or folder access');
  });
  check('dock fits viewport', () => {
    const dock = root.querySelector('.ct-island').getBoundingClientRect();
    assert(dock.width > 0 && dock.left >= -1 && dock.right <= innerWidth + 1, `Dock clips at ${dock.left}..${dock.right} in ${innerWidth}`);
    for (const tab of root.querySelectorAll('.ct-seg .ct-bead')) {
      const rect = tab.getBoundingClientRect();
      assert(rect.width >= 43 && rect.height >= 43, 'Dock target is too small');
    }
  });
  const input = local.querySelector('.ct-input');
  check('text-only attachment guard', () => {
    assert(local.querySelector('.ct-add').hidden, 'Local attachment button is visible');
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files: [new File(['invented'], 'fixture.txt', { type: 'text/plain' })] } });
    input.dispatchEvent(event);
    assert(!local.querySelector('.ct-attach'), 'Unsupported attachment entered the tray');
    assert(notices.some(text => text.includes('supports text messages')), 'Unsupported paste has no explanation');
    assert(!requests.some(request => request.path === '/local/upload'), 'Local uploaded an unsupported attachment');
  });
  const send = text => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); local.querySelector('.ct-compose').requestSubmit(); };
  send('This deliberately long Local-only message tests cancellation without sending any text to a hosted assistant.');
  await until(() => localStorage.getItem('ct.session.local') && requests.some(request => request.path === '/local/ollama' && request.method === 'POST') && local.querySelector('.ct-compose.ct-working'), 'Local stream acceptance');
  local.querySelector('.ct-compose').requestSubmit();
  await until(() => requests.some(request => request.path === '/local/ollama/stop') && !local.querySelector('.ct-compose.ct-working'), 'Local Stop completion');
  outcome.passed.push('Stop targets Local stream');
  const prompt = 'This second Local-only message is intentionally longer than sixty-four characters. Help me explore an invented idea.';
  send(prompt);
  await until(() => !local.querySelector('.ct-compose.ct-working') && local.querySelector('.ct-log').textContent.includes('scripted Local AI reply'), 'Local streamed answer');
  check('stream reaches completed answer', () => {
    assert(local.querySelector('.ct-log').textContent.includes('configured Ollama model'), 'Streamed answer missing');
    assert(requests.filter(request => request.path === '/local/ollama' && request.method === 'POST').length === 2, 'Unexpected Local submission count');
    assert(!requests.some(request => request.path.startsWith('/local/claude')), 'Local issued a Claude request');
  });
  document.activeElement?.blur();
  root.querySelector('.ct-bead[data-id="codex"]').click();
  await until(() => !root.querySelector('[data-chat="codex"]').hidden, 'Codex selection');
  root.querySelector('.ct-bead[data-id="local"]').click();
  await until(() => !local.hidden && requests.some(request => request.path === '/local/ollama/history'), 'Local history reload');
  await until(() => local.querySelector('.ct-log').textContent.includes('configured Ollama model'), 'Local transcript after switching');
  document.activeElement?.blur();
  check('switch retains completed Local conversation', () => {
    assert(local.querySelector('.ct-log').textContent.includes(prompt), 'Saved Local user text lost');
    assert(local.querySelector('.ct-log').textContent.includes('scripted Local AI reply'), 'Saved Local answer lost');
    assert(!requests.some(request => request.path === '/local/claude/brief'), 'Long Local message triggered Claude brief generation');
  });
  await wait(120);
  check('no browser runtime errors', () => assert(!errors.length, errors.join('; ')));
} catch (error) { outcome.errors.push(`${error.message}\n${error.stack ?? ''}`); outcome.chatText = root.textContent.slice(-2000); outcome.forms = [...root.querySelectorAll('.ct-compose')].map(form => form.className); }
outcome.requests = requests.map(({ method, path }) => `${method} ${path}`);
outcome.runtimeErrors = errors;
window.__localChatQA = outcome;
navigator.sendBeacon('/report?key=' + encodeURIComponent(new URL(location.href).searchParams.get('key')), JSON.stringify(outcome));
