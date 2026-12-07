// Compact server request log: one JSONL line per request in DATA_DIR/server-log/requests-YYYY-MM-DD.jsonl.
// Logged: time, method, route pattern, status, duration, error class. Never logged: query strings, bodies,
// headers (tokens, cookies), message text or money: the route keeps only plain lowercase words, other segments become :id / :file.
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const WORD = /^[a-z][a-z_-]{0,23}$/;

export function routePattern(rawUrl) {
  let path = String(rawUrl ?? "/").split(/[?#]/)[0] || "/";
  try { path = decodeURIComponent(path); } catch { /* keep the raw path; segments are still masked below */ }
  const segs = path.split("/").filter(Boolean);
  const out = segs.slice(0, 5).map((s) => (s.includes(".") ? ":file" : WORD.test(s) ? s : ":id"));
  if (segs.length > 5) out.push("*");
  return "/" + out.join("/");
}

// Error class only (constructor/name such as "TypeError"), never the message.
export const errorClass = (e) => {
  const n = String(e?.name ?? e?.constructor?.name ?? "Error");
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(n) ? n : "Error";
};

const localDay = (ms) => new Date(ms).toLocaleDateString("en-CA"); // YYYY-MM-DD in the host's time zone

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);

export function createRequestLog({ dataDir, maxBytesPerDay = 5 * 1024 * 1024, keepDays = 14, now = Date.now, flushMs = 1000 } = {}) {
  const dir = join(dataDir, "server-log");
  mkdirSync(dir, { recursive: true });
  let buf = [], timer = null, dropped = 0;
  const fileFor = (day) => join(dir, `requests-${day}.jsonl`);

  function prune() {
    const files = readdirSync(dir).filter((f) => /^requests-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keepDays))) try { unlinkSync(join(dir, f)); } catch { /* already gone */ }
  }
  function flush() {
    clearTimeout(timer); timer = null;
    if (!buf.length) return;
    const byDay = new Map();
    for (const e of buf) { const d = localDay(e.t); byDay.set(d, [...(byDay.get(d) ?? []), JSON.stringify(e) + "\n"]); }
    buf = [];
    let newDay = false;
    for (const [day, lines] of byDay) {
      const f = fileFor(day);
      let size = 0; try { size = statSync(f).size; } catch { newDay = true; }
      let text = "";
      for (const l of lines) { // size cap: lines that would push the day past it are dropped and counted
        if (size + Buffer.byteLength(l) > maxBytesPerDay) { dropped++; continue; }
        size += Buffer.byteLength(l); text += l;
      }
      if (text) try { appendFileSync(f, text); } catch (e) { console.warn("request log: could not append", errorClass(e)); }
    }
    if (newDay) prune();
  }
  function record({ method, url, status, ms, err }) {
    const e = { t: now(), m: METHODS.has(method) ? method : "OTHER", r: routePattern(url), s: Number(status) || 0, ms: Math.max(0, Math.round(ms)) };
    if (err) e.e = err;
    else if (e.s >= 500) e.e = `HTTP${e.s}`;
    buf.push(e);
    if (buf.length >= 200) flush();
    else if (!timer) { timer = setTimeout(flush, flushMs); timer.unref?.(); }
    return e;
  }
  // Call at the start of a request. Mark a thrown error with res.requestError = error before answering.
  function track(req, res) {
    const start = process.hrtime.bigint();
    let done = false;
    const finish = (aborted) => {
      if (done) return; done = true;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const err = res.requestError ? errorClass(res.requestError) : aborted && !res.writableFinished ? "ClientAborted" : null;
      record({ method: req.method, url: req.url, status: res.statusCode, ms, err });
    };
    res.once("finish", () => finish(false));
    res.once("close", () => finish(true));
  }
  function summary({ days = 1 } = {}) {
    flush();
    days = Math.min(keepDays, Math.max(1, Math.floor(Number(days)) || 1));
    const today = now(), routes = new Map(), errors = [];
    let total = 0;
    for (let i = days - 1; i >= 0; i--) {
      let text = ""; try { text = readFileSync(fileFor(localDay(today - i * 864e5)), "utf8"); } catch { continue; }
      for (const line of text.split("\n")) {
        if (!line) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        total++;
        const k = `${e.m} ${e.r}`;
        const row = routes.get(k) ?? { method: e.m, route: e.r, count: 0, errors: 0, ms: [] };
        row.count++; row.ms.push(e.ms);
        if (e.e) { row.errors++; errors.push({ at: new Date(e.t).toISOString(), method: e.m, route: e.r, status: e.s, error: e.e }); }
        routes.set(k, row);
      }
    }
    const rows = [...routes.values()].map(({ ms, ...r }) => { ms.sort((a, b) => a - b); return { ...r, p50: pct(ms, 50), p95: pct(ms, 95) }; })
      .sort((a, b) => b.count - a.count);
    return { days, total, errors: rows.reduce((n, r) => n + r.errors, 0), droppedOverCap: dropped, routes: rows, lastErrors: errors.slice(-20).reverse() };
  }
  // GET /local/analytics/server[?days=N] → summary. Returns true when it handled the request.
  async function handler(req, res, accessError) {
    if (req.method !== "GET" || String(req.url).split("?")[0] !== "/local/analytics/server") return false;
    const send = (code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(body)); };
    const denied = accessError?.(req);
    if (denied) { send(403, { error: denied }); return true; }
    const days = new URL(req.url, "http://x").searchParams.get("days");
    send(200, summary({ days }));
    return true;
  }
  return { track, record, flush, summary, handler, close: flush, dir };
}
