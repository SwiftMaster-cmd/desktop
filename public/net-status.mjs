// Site-wide connection status: explains network/server problems, keeps the page as it is,
// and retries on its own (with a "Retry now" button). Watches every /api request.
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

export function reasonFor(err) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return "You're offline";
  const st = err?.status ?? 0;
  if (st === 502 || st === 503 || st === 504) return "Your desktop's server is restarting";
  if (st >= 500) return "Your desktop's server had a problem";
  if (st === 403) return "Not allowed from here — try your Tailscale address";
  return "Can't reach your desktop";
}
// Only connection-type failures count (not "wrong password" or validation errors).
export const isConnectionProblem = (err) => err instanceof TypeError || err?.name === "TypeError" || [0, 502, 503, 504].includes(err?.status) || (err?.status >= 500) || (typeof navigator !== "undefined" && !navigator.onLine);

export function mountNetStatus({ onRetry }) {
  const bar = el("div", "net-bar"); bar.hidden = true; bar.setAttribute("role", "status");
  const text = el("span", "net-bar-text"), retry = el("button", "net-bar-retry", "Retry now"); retry.type = "button";
  bar.append(el("span", "net-bar-dot"), text, retry);
  const host = document.querySelector(".desktop-main");
  host?.insertBefore(bar, document.querySelector("#main-content"));
  let delay = 0, timer = null, tick = null, lastErr = null, retrying = false;
  const clear = () => { clearTimeout(timer); clearInterval(tick); };
  async function runRetry() {
    clear(); retrying = true; text.textContent = `${reasonFor(lastErr)} · retrying…`;
    try { await onRetry(); } catch (e) { if (isConnectionProblem(e)) problem(e); } finally { retrying = false; }
  }
  function problem(err) {
    lastErr = err;
    delay = Math.min(30, delay ? delay * 2 : 2);
    clear();
    let left = delay;
    const paint = () => { text.textContent = `${reasonFor(err)} · retrying in ${left}s`; };
    paint(); bar.hidden = false;
    tick = setInterval(() => { left = Math.max(0, left - 1); paint(); }, 1000);
    timer = setTimeout(runRetry, delay * 1000);
  }
  function ok() { if (bar.hidden && !delay) return; clear(); delay = 0; lastErr = null; bar.hidden = true; }
  retry.onclick = runRetry;
  addEventListener("offline", () => problem({ status: 0 }));
  addEventListener("online", () => { if (!bar.hidden) runRetry(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !bar.hidden && !retrying) runRetry(); });
  // Watch every request to the desktop's own API, including tools that call fetch directly.
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? "";
    const watched = url.startsWith("/api/") || url.startsWith(location.origin + "/api/");
    try {
      const res = await realFetch(input, init);
      if (watched) { if (res.status >= 502 || (res.status >= 500 && res.status !== 501)) problem({ status: res.status }); else ok(); }
      return res;
    } catch (err) {
      if (watched && err?.name !== "AbortError") problem(err);
      throw err;
    }
  };
  return { problem, ok, report(err) { if (isConnectionProblem(err)) problem(err); } };
}
