import fs from "fs";
const m = await import("../public/ct-kit.mjs");
const kit = m.kitMain.toString();
const CL = "</" + "script>";
const body = process.argv[2] || 'kit.know({"Should know":["**Not checked:** a long line of text that should wrap inside the sheet nicely.","**Second:** more."],"Can know":["**File:** x"]}); document.querySelector(".k-info").click();';
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>*{animation:none!important}.k-sheet{transition:none!important;transform:none!important;opacity:1!important}.k-sheet-back{opacity:1!important}:root{color-scheme:dark;--canvas:#000;--tile:#121212;--soft:#1a1a1a;--text:#f2f2f2;--muted:#999;--line:#262626;--aur1:#8a7cf0;--lx:0;--ly:0}</style><script>window.__VIEW_ID="v1";window.__VIEW_MAX=600;(${kit})();${CL}</head><body><pre id=o style="position:fixed;bottom:0;z-index:99999;background:#fff;color:#000;font:10px monospace;margin:0"></pre><script>addEventListener("error",e=>o.textContent+="ERR "+e.message+" ");try{${body}}catch(x){o.textContent+="CATCH "+x.message}${CL}</body></html>`;
fs.mkdirSync("/tmp/vis", { recursive: true });
fs.writeFileSync("/tmp/vis/k.html", page);
