// Renders each fixture through kit.viz in headless Firefox at several widths; writes /tmp/vizh/<domain>-<w>.png and an overflow report.
import { kitMain } from "../public/ct-kit.mjs";
import { vizCore, vizMain } from "../public/ct-viz.mjs";
import { healthViz } from "../local-host/viz-adapters.mjs";
import * as F from "../test/viz-fixtures.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("/tmp/vizh", { recursive: true });
import { execFileSync } from "node:child_process";
const health = healthViz({ goals: { sleepMin: 450, steps: 10000 }, days: [
  { date: "2026-12-02", steps: 18435, restingHr: 59, hrv: 52, recovery: 46, sleepMin: 302, sleepScore: 60 },
  { date: "2026-12-03", steps: 23473, restingHr: 53, hrv: 61, recovery: 67, sleepMin: 352, sleepScore: 71 },
  { date: "2026-12-04", steps: 19412, restingHr: 50, hrv: 63, recovery: 79, sleepMin: 426, sleepScore: 81 },
  { date: "2026-12-05", steps: null, restingHr: 50, hrv: null, recovery: null, sleepMin: 426, sleepScore: 81 }] }, { ring: { syncedAt: 1796446987, vo2: 54 }, sleep: { hrv: 67, stages: { deep: 90, light: 210, rem: 126, awake: 41 } } });
const all = { health, ...F };
const widths = (process.argv[2] || "320,375,768,1280,1920").split(",").map(Number);
const only = process.argv[3];
const vars = "--text:#1d1d1f;--muted:#6e6e73;--canvas:#fff;--tile:#fff;--soft:#f3f3f5;--line:#0000001a;--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--s5:#ee7fac;--s6:#008a17;--s7:#6a4ce2;--s8:#ec4647;";
for (const [name, spec] of Object.entries(all)) {
  if (only && only !== name) continue;
  for (const w of widths) {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${vars}}*{animation:none!important;transition:none!important}</style><script>window.__VIEW_ID="t";window.__VIEW_MAX=4000;(${kitMain.toString()})();(${vizMain.toString()})((${vizCore.toString()})())<\/script></head><body><script>kit.viz(${JSON.stringify(spec).replace(/</g, "\\u003c")});
requestAnimationFrame(()=>{const W=document.documentElement.clientWidth;const bad=[];document.querySelectorAll("*").forEach(e=>{if(e.closest(".v-raw"))return;const r=e.getBoundingClientRect();if(r.width&&(r.right>W+1||r.left<-1))bad.push(e.tagName+"."+(e.className.baseVal??e.className)+" "+Math.round(r.left)+".."+Math.round(r.right));if(e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).overflow==="hidden"&&e.clientWidth>0&&e.children.length===0&&!/svg|path/i.test(e.tagName))bad.push("CLIP "+e.tagName+"."+e.className+" "+(e.textContent||"").slice(0,30))});const p=document.createElement("pre");p.id="rep";p.style.cssText="position:fixed;left:0;bottom:0;font:9px monospace;background:#fff;color:#c00;margin:0;z-index:9;max-width:100%;white-space:pre-wrap";p.textContent="W="+W+" sw="+document.documentElement.scrollWidth+" bad="+bad.length+"\\n"+bad.slice(0,8).join("\\n");document.body.append(p);document.title="done"})<\/script></body></html>`;
    const f = `/tmp/vizh/${name}-${w}.html`; writeFileSync(f, html);
    try { execFileSync("firefox", ["--headless", "--screenshot", `/tmp/vizh/${name}-${w}.png`, `--window-size=${w},1800`, "file://" + f], { stdio: "ignore", timeout: 60000, env: { ...process.env, MOZ_HEADLESS: "1" } }); } catch (e) { console.log(name, w, "firefox failed", e.message.slice(0, 80)); }
  }
}
console.log("done");
