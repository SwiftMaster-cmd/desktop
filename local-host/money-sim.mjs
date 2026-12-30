// Money simulator page (owner, Dec 30: "I need to see it in full each time — is it a proper tool"). GET /local/money/sim
// renders the envelope forecast simulator full-page. Each load runs the agent-tools generator, which embeds the live
// envelope engine (build/synth/forecast) plus the current plan and OnePay ledger rows, so the page can never drift
// from the engine the 15-minute sync uses. Owner-only.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { kitMain } from "../public/ct-kit.mjs";

const CL = "</" + "script>";
export function pageHtml(viewScript) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Money simulator</title>
<style>:root{color-scheme:dark;--canvas:#000;--tile:#121212;--soft:#1a1a1a;--text:#f2f2f2;--muted:#999;--line:#262626;--aur1:#8a7cf0;--lx:0;--ly:0}
@media (prefers-color-scheme:light){:root{color-scheme:light;--canvas:#f5f5f7;--tile:#fff;--soft:#f0f0f2;--text:#111;--muted:#666;--line:#e2e2e6}}
body{margin:0 auto;max-width:720px;padding:12px 12px calc(24px + env(safe-area-inset-bottom));background:var(--canvas);color:var(--text);font-family:-apple-system,system-ui,sans-serif}</style>
<script>window.__VIEW_ID="money-sim";window.__VIEW_MAX=100000;(${kitMain.toString()})();${CL}</head><body>
${viewScript}
</body></html>`;
}

export function createMoneySim({ accessCheck, generator = join(homedir(), ".local/share/agent-tools/views/build-forecast-view.mjs"), run = null } = {}) {
  const gen = run ?? (() => new Promise((ok, no) => execFile(process.execPath, [generator], { timeout: 20e3, maxBuffer: 4e6 }, (e, out) => (e ? no(e) : ok(out)))));
  return async function handler(req, res) {
    const u = new URL(req.url, "http://x"); if (u.pathname !== "/local/money/sim") return false;
    const denied = accessCheck(req);
    if (denied) { res.writeHead(403, { "content-type": "text/plain" }); res.end(denied); return true; }
    try {
      const view = await gen();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(pageHtml(view));
    } catch { res.writeHead(500, { "content-type": "text/plain" }); res.end("Simulator unavailable (engine error)."); }
    return true;
  };
}
