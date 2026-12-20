// Full-screen agreement that blocks the app until it's accepted (door guests and members; never the owner).
// load() → { needed, title, intro, points, keys, confirms, version } · accept({ version, confirms }) → { ok, error }
// Several chat panes may ask at once: one screen, shared answer.
let showing = null;
export function agreementGate(opts) { return (showing ??= runGate(opts).finally(() => { showing = null; })); }
async function runGate({ load, accept }) {
  const a = await load().catch(() => null);
  if (!a?.needed) return true;
  return new Promise((done) => {
    const lay = document.createElement("div"); lay.className = "ag-lay"; lay.setAttribute("role", "dialog"); lay.setAttribute("aria-modal", "true");
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    lay.innerHTML = `<style>
.ag-lay{position:fixed;inset:0;z-index:2147483000;background:#000;color:#f2f2f2;display:flex;justify-content:center;overflow-y:auto;-webkit-overflow-scrolling:touch;font:16px/1.45 -apple-system,system-ui,sans-serif}
.ag-card{width:min(560px,100%);padding:max(28px,env(safe-area-inset-top)) 20px max(24px,env(safe-area-inset-bottom));box-sizing:border-box}
.ag-card h1{font-size:26px;margin:0 0 6px;letter-spacing:-.01em}.ag-intro{color:#a1a1a6;margin:0 0 18px}
.ag-pt{background:#1c1c1e;border-radius:16px;padding:12px 14px;margin:8px 0}.ag-pt b{display:block;font-size:15px;margin-bottom:2px}.ag-pt span{color:#c7c7cc;font-size:15px}
.ag-h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#8e8e93;margin:22px 0 6px}
.ag-keys{margin:0;padding:0 0 0 18px;color:#c7c7cc;font-size:15px}.ag-keys li{margin:6px 0}
.ag-ck{display:flex;gap:12px;align-items:flex-start;background:#1c1c1e;border-radius:14px;padding:12px 14px;margin:8px 0;font-size:15px;cursor:pointer}
.ag-ck input{width:22px;height:22px;flex:none;margin:0;accent-color:#0a84ff}
.ag-go{width:100%;margin-top:16px;border:0;border-radius:999px;padding:15px;font:600 17px system-ui;background:#0a84ff;color:#fff;transition:opacity .2s}
.ag-go:disabled{opacity:.35}.ag-err{color:#ff6961;font-size:14px;min-height:1.2em;margin:8px 0 0;text-align:center}
</style><div class="ag-card"><h1>${esc(a.title)}</h1><p class="ag-intro">${esc(a.intro)}</p>
${a.points.map(([t, d]) => `<div class="ag-pt"><b>${esc(t)}</b><span>${esc(d)}</span></div>`).join("")}
<div class="ag-h2">Your keys</div><ul class="ag-keys">${a.keys.map((k) => `<li>${esc(k)}</li>`).join("")}</ul>
<div class="ag-h2">To continue</div>${a.confirms.map((c, i) => `<label class="ag-ck"><input type="checkbox" data-i="${i}"><span>${esc(c)}</span></label>`).join("")}
<button class="ag-go" type="button" disabled>I agree</button><p class="ag-err"></p></div>`;
    const boxes = [...lay.querySelectorAll("input[type=checkbox]")], go = lay.querySelector(".ag-go"), err = lay.querySelector(".ag-err");
    const paint = () => { go.disabled = !boxes.every((b) => b.checked); };
    boxes.forEach((b) => b.addEventListener("change", paint));
    go.onclick = async () => {
      go.disabled = true; err.textContent = "";
      const r = await accept({ version: a.version, confirms: boxes.map((b) => b.checked) }).catch((e) => ({ ok: false, error: e.message }));
      if (r?.ok) { lay.remove(); document.documentElement.style.overflow = ""; done(true); }
      else { err.textContent = r?.error || "Couldn't save. Try again."; paint(); }
    };
    document.documentElement.style.overflow = "hidden";
    document.body.append(lay);
  });
}
