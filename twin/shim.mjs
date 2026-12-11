// Public twin: the real app, with every server call answered in the browser from made-up data.
// Nothing leaves the page; writes are kept in memory for the visit only.
import { routes } from "./fixtures.mjs";

const realFetch = globalThis.fetch.bind(globalThis);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const misses = new Set();
const miss = (method, path) => {
  const k = `${method} ${path}`;
  if (misses.has(k)) return;
  misses.add(k);
  if (globalThis.__TWIN_DEV__) realFetch("/__miss", { method: "POST", body: k }).catch(() => {});
};

async function answer(method, url, body, signal) {
  for (const [pattern, handler] of routes) {
    const m = typeof pattern === "string" ? (pattern === url.pathname ? [] : null) : url.pathname.match(pattern);
    if (!m) continue;
    const out = await handler({ method, url, body, signal, params: m.slice?.(1) ?? [] });
    if (out instanceof Response) return out;
    if (out !== undefined) return json(out);
  }
  miss(method, url.pathname);
  return method === "GET" ? json({ ok: true, items: [], demo: true }) : json({ ok: true, demo: true });
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url, location.href);
  const method = (init.method || input.method || "GET").toUpperCase();
  const local = url.origin === location.origin;
  if (local && /^\/(api|local|coop|mcp|__)/.test(url.pathname) && url.pathname !== "/__miss") {
    let body = init.body;
    try { body = typeof body === "string" ? JSON.parse(body) : body; } catch {}
    return answer(method, url, body, init.signal ?? input?.signal);
  }
  if (!local) return json({ error: "The demo works offline." }, 503); // no third-party calls from the twin
  return realFetch(input, init);
};

// Live streams (chat, terminal, co-op rooms) are quiet in the demo.
class QuietSource extends EventTarget {
  constructor(url) { super(); this.url = String(url); this.readyState = 1; this.onmessage = this.onerror = this.onopen = null; }
  close() { this.readyState = 2; }
}
QuietSource.CONNECTING = 0; QuietSource.OPEN = 1; QuietSource.CLOSED = 2;
globalThis.EventSource = QuietSource;
class QuietSocket extends EventTarget {
  constructor(url) { super(); this.url = String(url); this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000 })); }
  send() {} close() {}
}
globalThis.WebSocket = QuietSocket;
navigator.sendBeacon = () => true;
if (navigator.serviceWorker) navigator.serviceWorker.register = async () => ({ pushManager: { getSubscription: async () => null, subscribe: async () => null }, update() {}, unregister: async () => true });
document.documentElement.dataset.twin = "1";
if (globalThis.__TWIN_DEV__) {
  const report = (k) => realFetch("/__miss", { method: "POST", body: k }).catch(() => {});
  addEventListener("error", (e) => report(`ERROR ${e.message} @ ${e.filename}:${e.lineno}`));
  addEventListener("unhandledrejection", (e) => report(`REJECT ${e.reason?.stack || e.reason}`));
  const ce = console.error; console.error = (...a) => { report("CONSOLE " + a.map(String).join(" ")); ce(...a); };
}
// First visit lands on the demo conversation instead of an empty chat.
try { if (!localStorage.getItem("ct.session")) localStorage.setItem("ct.session", "demo-twin"); } catch {}
