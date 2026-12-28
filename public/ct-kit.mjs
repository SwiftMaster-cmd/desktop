// The view kit: a self-contained toolkit preloaded into every sandboxed `view` block in the Claude chat.
// It must not reference anything outside this function — it is serialized with toString() into the iframe.
// Add a piece here whenever a view needed something new, so later views can just call it.
export function kitMain() {
  const ID = window.__VIEW_ID;
  // Usage for the chat's tracker: ids, counts and timings only (never text). Only real taps count, not the fingertip's own.
  const ux = (...m) => { try { parent.postMessage({ ctView: ID, ux: m }, "*"); } catch {} };
  const uxHash = (s) => { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0).toString(36); };
  const uxUsed = new Set(); let uxRendered = false, uxErrors = 0, uxAuto = false; // uxAuto: the fingertip is tapping, not you
  const uxErr = (err) => { uxErrors++; if (uxErrors > 20) return; const name = String(err?.name || typeof err).replace(/[^\w]/g, "").slice(0, 24) || "Error"; ux("err", name, uxHash(err?.message ?? err ?? "")); };
  addEventListener("error", (e) => uxErr(e.error ?? { name: "Error", message: e.message }));
  addEventListener("unhandledrejection", (e) => uxErr(e.reason));
  // A folded exchange can hide this frame between mounting and load. Zero layout is not a failed render.
  let uxLoaded = false;
  const hasLayout = () => document.body?.getClientRects().length > 0 && document.body.getBoundingClientRect().width > 0;
  const uxRender = () => {
    if (!uxLoaded || uxRendered || !hasLayout()) return;
    const shown = [...document.body.children].some((n) => !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName) && n.getBoundingClientRect().height > 0);
    uxRendered = true; ux("render", shown && !uxErrors ? 1 : 0, Math.round(performance.now()), uxErrors, ...[...uxUsed].slice(0, 20));
  };
  addEventListener("load", () => { uxLoaded = true; setTimeout(uxRender, 0); });
  document.addEventListener("click", (e) => {
    if (uxAuto) return; const t = e.target, idx = (el) => [...el.parentNode.children].indexOf(el);
    if (uxTap(t, idx) === false) setTimeout(() => uxLate(t, idx), 0); // rows and "More" open after this listener: look once they have
  });
  function uxTap(t, idx) {
    let b;
    if ((b = t.closest(".k-board > .k-tile")) && b.classList.contains("on")) return ux("tile", b.dataset.more ? -1 : +b.dataset.i);
    if ((b = t.closest(".k-info")) && b.classList.contains("on")) return ux("know", 0);
    if ((b = t.closest(".k-depth button"))) return ux("layer", +b.dataset.d);
    if ((b = t.closest(".k-tabs button"))) return ux("tab", idx(b));
    if ((b = t.closest(".k-ask button"))) return ux("ask", idx(b), b.parentNode.children.length);
    if ((b = t.closest(".k-copy"))) return ux("copy");
    if ((b = t.closest(".k-ck-sum")) && b.parentNode.classList.contains("open")) return ux("expand", "checks");
    return false;
  }
  function uxLate(t, idx) {
    let b;
    if ((b = t.closest(".k-fold > summary")) && b.parentNode.open) return ux("expand", "more");
    if ((b = t.closest(".k-row")) && b.classList.contains("open") && !t.closest("button,a,input")) return ux("row", idx(b));
  }
  const css = `
  *{box-sizing:border-box}html,body{margin:0;overflow:hidden;background:transparent;color:var(--text);font:14px/1.45 system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
  body{padding:0 0 4px;display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
  .k-title{margin:0;font-size:1.2rem;font-weight:650;letter-spacing:-.015em;line-height:1.2;color:var(--text);overflow-wrap:anywhere}
  .k-sub{margin:-6px 0 0;color:var(--muted);font-size:12.5px}
  .k-card{position:relative;background:var(--tile);border-radius:var(--r-md,14px);padding:10px 12px;animation:k-in .55s cubic-bezier(.22,1,.36,1) both}
  .k-card h3{margin:0 0 6px;font-size:var(--fs-xs,12px);font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
  .k-glow{border:1px solid transparent;background:linear-gradient(var(--tile),var(--tile)) padding-box,conic-gradient(from var(--r,0deg),var(--aur1),var(--aur2),var(--aur3),var(--aur4),var(--aur1)) border-box;animation:k-in .55s both,k-spin 7s linear infinite}
  .k-stats{display:grid;grid-template-columns:repeat(var(--c,2),minmax(0,1fr));gap:6px}@media(min-width:640px){.k-stats{grid-template-columns:repeat(var(--cw,var(--c,2)),minmax(0,1fr))}}.k-stats[data-n='3'] .k-stat b{font-size:clamp(15px,4.8vw,20px)}.k-stat b,.k-stat span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-stat span{display:block}
  .k-stat{background:var(--tile);border-radius:var(--r-md,14px);padding:9px 11px;animation:k-in .5s cubic-bezier(.34,1.4,.64,1) both}
  .k-stat b{display:block;font-size:20px;font-weight:750;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
  .k-stat span{font-size:11.5px;color:var(--muted)}
  .k-stat[data-tone=ok] b{color:var(--tone-ok)}.k-stat[data-tone=warn] b{color:var(--tone-warn)}.k-stat[data-tone=bad] b{color:var(--tone-bad)}
  .k-row{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;padding:8px 10px;border-radius:var(--r-sm,10px);background:var(--soft);animation:k-rise .4s both;cursor:pointer}
  .k-row+.k-row{margin-top:4px}.k-row p{margin:0;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .k-row.open p{white-space:normal}.k-row small{color:var(--muted);font-size:11.5px;font-variant-numeric:tabular-nums}
  .k-row .k-detail{display:none;grid-column:1/-1;color:var(--muted);font-size:12.5px}.k-row.open .k-detail{display:block}
  .k-dot{width:9px;height:9px;border-radius:50%;background:var(--muted)}
  .k-dot[data-tone=ok]{background:var(--tone-ok)}.k-dot[data-tone=warn]{background:var(--tone-warn)}.k-dot[data-tone=bad]{background:var(--tone-bad);box-shadow:0 0 0 0 var(--tone-bad);animation:k-ping 1.6s infinite}
  .k-group{font-size:var(--fs-2xs,11px);font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:10px 2px 4px}
  .k-chips{display:flex;flex-wrap:wrap;gap:6px}.k-chip{padding:5px 11px;border-radius:var(--r-pill,999px);background:var(--soft);font-size:12.5px;font-weight:600;cursor:pointer;border:0;color:var(--text);transition:transform .2s}
  .k-chip.on{background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 40%,var(--soft)),color-mix(in srgb,var(--aur2) 35%,var(--soft)))}.k-chip:active{transform:scale(.94)}
  .k-tabs{display:flex;gap:4px;padding:3px;border-radius:var(--r-md,14px);background:var(--soft);margin-bottom:8px}
  .k-tabs button{flex:1;border:0;background:none;color:var(--muted);font:650 12.5px system-ui;padding:7px;border-radius:var(--r-sm,10px);cursor:pointer}
  .k-tabs button.on{color:var(--text);background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 22%,var(--tile)),color-mix(in srgb,var(--aur2) 18%,var(--tile)));box-shadow:0 1px 3px #0000002a}
  .k-bar{height:7px;border-radius:var(--r-sm,10px);background:var(--soft);overflow:hidden}.k-bar i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--aur1),var(--aur2),var(--aur3));animation:k-fill 1s cubic-bezier(.22,1,.36,1) both}
  table.k-table{width:100%;border-collapse:collapse;font-size:var(--fs-sm,13px)}.k-table th{text-align:left;font-size:var(--fs-2xs,11px);color:var(--muted);font-weight:700;padding:6px 8px;cursor:pointer;user-select:none;letter-spacing:.04em;text-transform:uppercase}
  .k-table td{padding:7px 8px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}.k-table tr{animation:k-rise .35s both}
  .k-table.k-stack,.k-stack tbody,.k-stack tr{display:block}.k-stack tr:first-child{display:none}.k-stack tr{display:flex;flex-wrap:wrap;border-top:1px solid var(--line);padding:6px 0}.k-stack tr:nth-child(2){border-top:0}
  .k-stack td{border:0;padding:2px 8px;width:100%;display:flex;justify-content:space-between;gap:12px;box-sizing:border-box;overflow-wrap:anywhere}.k-stack td::before{content:attr(data-l);color:var(--muted);font-size:var(--fs-2xs,11px);font-weight:700;letter-spacing:.04em;text-transform:uppercase;flex:none}
  .k-stack td.k-ti{order:-1;font-weight:600}.k-stack td.k-ti::before{display:none}
  .k-search{width:100%;border:0;border-radius:var(--r-sm,10px);background:var(--soft);color:var(--text);font:14px system-ui;padding:9px 12px;outline:none;margin-bottom:6px}
  svg.k-svg{display:block;width:100%;height:auto;max-height:280px;overflow:visible}
  .k-axis{font:500 9px system-ui;fill:var(--muted)}.k-val{font:700 9.5px system-ui;fill:var(--text)}
  .k-grid{stroke:color-mix(in srgb,var(--muted) 18%,transparent)}.k-base{stroke:color-mix(in srgb,var(--muted) 45%,transparent)}
  .k-barm{transform-box:fill-box;transform-origin:50% 100%;animation:k-grow .7s cubic-bezier(.34,1.3,.64,1) both;cursor:pointer;transition:opacity .2s}
  .k-line{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;animation:k-draw 1.1s cubic-bezier(.45,.05,.3,1) both}
  .k-has-on .k-barm:not(.on),.k-has-on .k-slice:not(.on){opacity:.4}
  .k-slice{transform-origin:90px 90px;animation:k-slice .7s cubic-bezier(.34,1.3,.64,1) both;cursor:pointer}
  .k-remote{position:relative;min-height:var(--rm-h,340px);border-radius:var(--r-xl,24px);background:radial-gradient(circle at 50% 45%,color-mix(in srgb,var(--aur1) 10%,var(--tile)),var(--tile) 70%);touch-action:none;user-select:none;-webkit-user-select:none;overflow:hidden;outline:none;display:grid;place-items:center;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--muted) 18%,transparent)}.k-rm-status{position:absolute;top:14px;left:0;right:0;text-align:center;font-weight:750;font-size:15px}.k-rm-hint{position:absolute;bottom:14px;left:0;right:0;text-align:center;font-size:var(--fs-xs,12px);color:var(--muted)}.k-rm-glyph{font-size:64px;opacity:.25;line-height:1;pointer-events:none}.k-remote.has-body .k-rm-glyph{position:absolute;opacity:0}.k-remote.has-body .k-rm-glyph.go{opacity:.9}.k-rm-body{pointer-events:none}.k-rm-glyph.go{animation:k-rm .45s cubic-bezier(.22,1,.36,1)}.k-rm-glyph.sw-up.go{--tx:0;--ty:-40px}.k-rm-glyph.sw-down.go{--tx:0;--ty:40px}.k-rm-glyph.sw-left.go{--tx:-40px;--ty:0}.k-rm-glyph.sw-right.go{--tx:40px;--ty:0}@keyframes k-rm{0%{opacity:.9;transform:translate(0,0) scale(1.2)}100%{opacity:.25;transform:translate(var(--tx,0),var(--ty,0)) scale(1)}}.k-rm-ring{position:absolute;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;border:2px solid var(--aur1);pointer-events:none;animation:k-rmr .6s ease-out forwards}@keyframes k-rmr{to{transform:scale(5);opacity:0}}.k-lobby{background:var(--tile);border-radius:var(--r-md,14px);padding:14px}.k-lobby p{margin:0 0 10px;font-size:13.5px}.k-lb-roles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}.k-lobby .k-lb-role{all:unset;box-sizing:border-box;cursor:pointer;padding:12px;border-radius:var(--r-md,14px);background:var(--soft);text-align:center;display:grid;gap:2px}.k-lb-role b{font-size:26px}.k-lb-role span{font-weight:750}.k-lb-role em{font-style:normal;font-size:var(--fs-2xs,11px);color:var(--muted)}.k-lobby .k-lb-role.here{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--tone-ok) 70%,transparent)}.k-lobby .k-lb-role.mine{box-shadow:inset 0 0 0 2px var(--aur2)}.k-lobby .k-lb-go{all:unset;box-sizing:border-box;cursor:pointer;display:block;width:100%;margin-top:10px;padding:13px;border-radius:var(--r-md,14px);text-align:center;font-weight:800;color:#0f131a;background:linear-gradient(135deg,var(--aur2),var(--aur1))}
  .k-lobby .k-lb-role.active{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--tone-ok) 75%,transparent)}.k-lobby .k-lb-role.away{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--tone-warn) 70%,transparent)}.k-lobby .k-lb-role.missing{opacity:.75}.k-lb-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;background:var(--muted);vertical-align:1px}.k-lb-role.active .k-lb-dot{background:var(--tone-ok)}.k-lb-role.away .k-lb-dot{background:var(--tone-warn)}.k-lobby .k-lb-go:disabled{opacity:.45;cursor:default}.k-lb-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px}.k-lb-tip{font-size:var(--fs-2xs,11px);color:var(--muted)}.k-lobby .k-lb-snd{all:unset;cursor:pointer;font-size:var(--fs-xs,12px);font-weight:700;padding:6px 10px;border-radius:var(--r-pill,999px);background:var(--soft)}.k-veil{position:absolute;inset:0;display:grid;place-content:center;gap:6px;text-align:center;background:color-mix(in srgb,var(--canvas,#0f131a) 78%,transparent);backdrop-filter:blur(3px);z-index:5;border-radius:inherit;font-weight:700}.k-veil b{font-size:34px}
  .k-fx{position:absolute;left:0;top:0;width:100%;pointer-events:none;z-index:50}.k-flash{position:fixed;inset:0;pointer-events:none;z-index:49;animation:k-flash .45s ease-out forwards}@keyframes k-flash{from{opacity:.55}to{opacity:0}}.k-banner{position:fixed;left:50%;top:38%;z-index:60;display:grid;gap:2px;text-align:center;padding:14px 26px;border-radius:var(--r-lg,20px);transform:translate(-50%,-50%);background:color-mix(in srgb,var(--tile) 88%,transparent);backdrop-filter:blur(8px);box-shadow:0 18px 50px #0008,inset 0 0 0 1px color-mix(in srgb,var(--text) 12%,transparent);animation:k-ban 1.5s cubic-bezier(.22,1.4,.36,1) both;pointer-events:none}.k-banner b{font-size:clamp(24px,7vw,40px);font-weight:900;letter-spacing:-.02em;background:linear-gradient(135deg,var(--aur2),var(--aur1));-webkit-background-clip:text;background-clip:text;color:transparent}.k-banner.win b{background-image:linear-gradient(135deg,#ffd77a,#6be0c8)}.k-banner.lose b{background-image:linear-gradient(135deg,#ff8fa3,var(--tone-bad))}.k-banner span{font-size:var(--fs-sm,13px);color:var(--muted);font-weight:650}@keyframes k-ban{0%{opacity:0;transform:translate(-50%,-50%) scale(.6)}18%{opacity:1;transform:translate(-50%,-50%) scale(1)}80%{opacity:1;transform:translate(-50%,-50%) scale(1)}100%{opacity:0;transform:translate(-50%,-62%) scale(.96)}}.k-card3{--cw:84px;position:relative;width:var(--cw);aspect-ratio:5/7;perspective:600px;flex:none}.k-card3>div{position:absolute;inset:0;border-radius:calc(var(--cw)*.13);backface-visibility:hidden;transition:transform .5s cubic-bezier(.3,1.3,.5,1)}.k-c-face{background:linear-gradient(160deg,#fffdf6,#ece6d6);color:#1d1b2a;box-shadow:0 8px 22px #0007,inset 0 0 0 1px #0001;display:grid;place-items:center;overflow:hidden}.k-c-face::after{content:"";position:absolute;inset:0;background:linear-gradient(115deg,transparent 35%,#fff8 48%,transparent 60%);transform:translateX(-60%);transition:transform .8s}.k-card3:hover .k-c-face::after{transform:translateX(60%)}.k-c-face b{font-size:calc(var(--cw)*.46);font-weight:900;letter-spacing:-.04em;line-height:1}.k-c-face i{position:absolute;font-style:normal;font-weight:850;font-size:calc(var(--cw)*.16)}.k-c-face .tl{top:7%;left:10%}.k-c-face .br{bottom:7%;right:10%}.k-c-face em{position:absolute;bottom:4%;left:0;right:0;text-align:center;font-style:normal;font-size:calc(var(--cw)*.11);font-weight:700;color:#0008;text-transform:uppercase;letter-spacing:.08em}.k-card3.accent .k-c-face{background:linear-gradient(160deg,#ffe49a,#ffb36b)}.k-c-back{transform:rotateY(180deg);background:radial-gradient(circle at 30% 25%,#ffffff30,transparent 40%),repeating-linear-gradient(45deg,var(--aur1) 0 7px,var(--aur2) 7px 14px);box-shadow:0 8px 22px #0007,inset 0 0 0 4px #ffffffd0,inset 0 0 0 5px #0002}.k-card3.back .k-c-face{transform:rotateY(180deg)}.k-card3.back .k-c-back{transform:rotateY(0)}.k-card3.flipping{animation:k-cardpop .52s cubic-bezier(.3,1.5,.5,1)}@keyframes k-cardpop{40%{transform:translateY(-10px) scale(1.06)}}.k-chip2{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:var(--r-pill,999px);background:var(--soft);font-size:var(--fs-xs,12px);font-weight:750}.k-chip2.win{background:color-mix(in srgb,var(--tone-ok) 25%,var(--soft))}.k-chip2.lose{background:color-mix(in srgb,var(--tone-bad) 25%,var(--soft))}.k-btn{all:unset;box-sizing:border-box;cursor:pointer;display:block;width:100%;padding:13px;border-radius:var(--r-md,14px);text-align:center;font-weight:800;transition:transform .12s}.k-btn:active{transform:scale(.97)}.k-btn.primary{color:#0f131a;background:linear-gradient(135deg,var(--aur2),var(--aur1));box-shadow:0 8px 20px color-mix(in srgb,var(--aur2) 30%,transparent)}.k-btn.ghost{background:var(--soft);color:var(--text)}.k-remote .k-rm-body{will-change:transform}
  .k-seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;margin-top:10px}.k-seg button{all:unset;cursor:pointer;padding:9px 6px;border-radius:var(--r-md,14px);background:var(--soft);text-align:center;display:grid;gap:1px}.k-seg b{font-size:var(--fs-sm,13px)}.k-seg span{font-size:10.5px;color:var(--muted)}.k-seg button.on{box-shadow:inset 0 0 0 2px var(--aur2);background:color-mix(in srgb,var(--aur2) 14%,var(--soft))}.k-set{position:fixed;inset:0;z-index:70;background:#0008;display:grid;place-items:end center;animation:k-in .2s}.k-set-card{width:min(100%,420px);background:var(--tile);border-radius:var(--r-lg,20px) var(--r-lg,20px) 0 0;padding:16px;display:grid;gap:12px;box-shadow:0 -10px 40px #0008}.k-set-h{display:flex;align-items:center}.k-set-h button{all:unset;cursor:pointer;margin-left:auto;width:28px;height:28px;border-radius:50%;background:var(--soft);text-align:center;line-height:28px}.k-set-row{display:flex;align-items:center;gap:12px;font-weight:650}.k-set-row input[type=range]{flex:1;accent-color:var(--aur2)}.k-set-row input[type=checkbox]{margin-left:auto;width:20px;height:20px;accent-color:var(--aur2)}.k-set-test{display:flex;flex-wrap:wrap;gap:6px}.k-set-test button{all:unset;cursor:pointer;padding:7px 11px;border-radius:var(--r-pill,999px);background:var(--soft);font-size:var(--fs-xs,12px);font-weight:700;text-transform:capitalize}.k-set-tip{margin:0;font-size:11.5px;color:var(--muted)}.k-say{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:var(--r-md,14px);background:color-mix(in srgb,var(--tile) 92%,transparent);box-shadow:0 8px 24px #0007,inset 0 0 0 1px color-mix(in srgb,var(--text) 10%,transparent);backdrop-filter:blur(6px)}.k-say-face{font-size:var(--fs-xl,22px);line-height:1;filter:drop-shadow(0 0 8px var(--aur1))}.k-say em{display:block;font-style:normal;font-size:10.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--aur1)}.k-say p{margin:1px 0 0;font-size:13.5px;font-weight:600;min-height:1.3em}.k-say[data-mood=warn] em{color:#ff8f7a}.k-say[data-mood=warn] .k-say-face{filter:drop-shadow(0 0 10px var(--tone-bad))}.k-say[data-mood=gloat] em{color:#ffc94d}
  .k-pad{position:relative;display:grid;grid-template-columns:1.3fr 1fr;gap:10px;min-height:var(--pad-h,320px);touch-action:none;user-select:none;-webkit-user-select:none}.k-pad-status{position:absolute;top:10px;left:0;right:0;text-align:center;font-weight:750;font-size:var(--fs-md,14px);pointer-events:none;z-index:1}.k-pad-l{position:relative;border-radius:var(--r-xl,24px);background:radial-gradient(circle at 50% 55%,color-mix(in srgb,var(--aur1) 10%,var(--tile)),var(--tile) 70%);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--muted) 18%,transparent);overflow:hidden;touch-action:none}.k-pad-l span{position:absolute;bottom:10px;left:0;right:0;text-align:center;font-size:var(--fs-2xs,11px);color:var(--muted)}.k-pad-ring{position:absolute;left:50%;top:55%;width:110px;height:110px;margin:-55px 0 0 -55px;border-radius:50%;box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--muted) 35%,transparent);opacity:.5;transition:opacity .15s}.k-pad-ring.on{opacity:1}.k-pad-ring i{position:absolute;left:50%;top:50%;width:52px;height:52px;margin:-26px 0 0 -26px;border-radius:50%;background:radial-gradient(circle at 35% 30%,var(--aur1),color-mix(in srgb,var(--aur2) 70%,#000));box-shadow:0 6px 18px #0008}.k-pad-r{display:grid;gap:10px;align-content:stretch}.k-pad .k-pad-btn{all:unset;cursor:pointer;border-radius:var(--r-xl,24px);display:grid;place-items:center;font-weight:900;font-size:var(--fs-lg,18px);letter-spacing:.02em;color:#0f131a;background:linear-gradient(145deg,var(--aur2),var(--aur1));box-shadow:0 10px 26px color-mix(in srgb,var(--aur2) 35%,transparent),inset 0 -6px 0 #0003;touch-action:none;transition:transform .06s}.k-pad .k-pad-btn.on{transform:scale(.95) translateY(2px);box-shadow:0 4px 12px color-mix(in srgb,var(--aur2) 30%,transparent),inset 0 -2px 0 #0003}
  .k-fold{border-radius:var(--r-md,14px);background:var(--tile);margin-top:6px;min-width:0;max-width:100%;overflow:hidden}.k-fold>summary{list-style:none;display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:pointer;font-size:var(--fs-sm,13px);font-weight:650}.k-fold>summary::-webkit-details-marker{display:none}.k-fold>summary em{flex:1;min-width:0;font-style:normal;font-weight:500;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-fold>summary b{font-size:var(--fs-2xs,11px);color:var(--muted);background:var(--soft);border-radius:var(--r-sm,10px);padding:1px 7px}.k-fold[open]>summary{border-bottom:1px solid var(--soft)}.k-fold-body{display:grid;gap:8px;padding:8px}.k-hbars{display:grid;gap:7px}.k-hbar{display:grid;grid-template-columns:1fr auto;gap:3px 10px;font-size:12.5px;cursor:pointer;animation:k-rise .4s both}.k-hbar span{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-hbar b{font-variant-numeric:tabular-nums}.k-hbar i{grid-column:1/-1;height:7px;border-radius:var(--r-sm,10px);background:var(--soft);overflow:hidden}.k-hbar s{display:block;height:100%;border-radius:inherit;background:var(--s1);transform-origin:left;animation:k-fill 1s cubic-bezier(.22,1,.36,1) both}
  .k-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--muted);margin:2px 0 6px}.k-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
  .k-tip{position:fixed;z-index:9;padding:5px 9px;border-radius:var(--r-sm,10px);background:var(--text);color:var(--canvas);font:600 12px system-ui;pointer-events:none;transform:translate(-50%,-120%);white-space:nowrap;animation:k-in .2s both}
  .k-node rect{fill:var(--soft);stroke:color-mix(in srgb,var(--aur1) 50%,transparent)}.k-node text{font:600 11px system-ui;fill:var(--text)}
  .k-edge{fill:none;stroke:color-mix(in srgb,var(--muted) 70%,transparent);stroke-width:1.5;stroke-dasharray:1;animation:k-draw .8s ease-out both}
  @property --r{syntax:"<angle>";inherits:false;initial-value:0deg}
  @keyframes k-spin{to{--r:360deg}}@keyframes k-aur{from{background-position:100% 0}to{background-position:0 0}}
  @keyframes k-in{from{opacity:0;filter:blur(6px);transform:translateY(6px) scale(.97)}}@keyframes k-rise{from{opacity:0;transform:translateY(6px)}}
  @keyframes k-grow{from{transform:scaleY(0)}}@keyframes k-draw{from{stroke-dashoffset:1}}@keyframes k-fill{from{width:0}}
  @keyframes k-slice{from{opacity:0;transform:scale(.6) rotate(-30deg)}}@keyframes k-ping{70%{box-shadow:0 0 0 7px transparent}100%{box-shadow:0 0 0 0 transparent}}

  .k-know{position:relative;border-radius:var(--r-lg,20px);background:var(--tile);overflow:hidden;animation:k-in .55s .1s both}
  .k-depth{position:relative;display:flex;gap:2px;padding:4px;margin:8px;border-radius:var(--r-md,14px);background:var(--soft)}
  .k-depth button{position:relative;z-index:1;flex:1;display:flex;align-items:center;justify-content:center;gap:6px;border:0;background:none;color:var(--muted);font:650 12.5px system-ui;padding:8px 6px;border-radius:var(--r-sm,10px);cursor:pointer;transition:color .3s}
  .k-depth button.on{color:var(--text)}.k-depth button em{font-style:normal;font-size:10.5px;min-width:18px;padding:1px 6px;border-radius:var(--r-sm,10px);background:color-mix(in srgb,var(--muted) 18%,transparent)}
  .k-depth .k-knob{position:absolute;z-index:0;top:4px;bottom:4px;left:4px;border-radius:var(--r-sm,10px);background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 26%,var(--tile)),color-mix(in srgb,var(--aur2) 20%,var(--tile)) 60%,color-mix(in srgb,var(--aur3) 16%,var(--tile)));box-shadow:0 1px 3px #0000002a,0 0 16px -6px var(--aur-glow);transition:transform .5s cubic-bezier(.34,1.4,.64,1),width .5s cubic-bezier(.34,1.4,.64,1)}
  .k-depth.hint button:not(.on) em{animation:k-hint 1.6s ease-in-out 2}
  .k-layers{display:grid;grid-template-rows:0fr;transition:grid-template-rows .55s cubic-bezier(.34,1.15,.64,1)}
  .k-layers.open{grid-template-rows:1fr}.k-layers>div{overflow:hidden}
  .k-layer{padding:0 12px 4px}.k-layer+.k-layer{border-top:1px dashed var(--line);margin-top:4px;padding-top:8px}
  .k-layer h4{margin:6px 0 4px;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);display:flex;align-items:center;gap:6px}
  .k-layer h4::before{content:"";width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--aur1),var(--aur2))}
  .k-item{display:flex;gap:9px;padding:7px 2px;font-size:13.5px;line-height:1.45;opacity:0;transform:translateY(6px);filter:blur(4px);transition:opacity .4s,transform .45s cubic-bezier(.34,1.4,.64,1),filter .4s}
  .k-layers.open .k-item{opacity:1;transform:none;filter:none}
  .k-item::before{content:"";flex:none;width:3px;border-radius:3px;margin:3px 0;background:linear-gradient(var(--aur1),var(--aur2));opacity:.7}
  .k-item b{font-weight:700}.k-item code,.k-code{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
  .k-item code{padding:1px 5px;border-radius:var(--r-xs,6px);background:var(--soft)}
  .k-code{position:relative;display:block;flex:1;margin:0;padding:8px 10px;border-radius:var(--r-sm,10px);background:var(--soft);white-space:pre-wrap;word-break:break-word}
  .k-copy{position:absolute;top:5px;right:5px;border:0;border-radius:var(--r-xs,6px);background:var(--tile);color:var(--muted);font:600 10.5px system-ui;padding:3px 7px;cursor:pointer}
  .k-copy.done{color:var(--tone-ok)}
  @keyframes k-hint{50%{background:color-mix(in srgb,var(--aur2) 45%,transparent);color:var(--text)}}

  .k-checks{min-width:0}.k-ck-sum{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;max-width:100%;padding:3px 10px 3px 3px;border-radius:var(--r-pill,999px);background:var(--soft);cursor:pointer;font-size:var(--fs-xs,12px);color:var(--muted)}.k-ck-sum:active{transform:scale(.97)}.k-ck-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-ck-text b{color:var(--text);font-weight:650}.k-ck-text i{font-style:normal}.k-cdots{display:flex;flex:none}.k-cdot{flex:none;display:block;margin-left:-4px;border-radius:50%;box-shadow:0 0 0 2px var(--soft)}.k-cdot:first-child{margin-left:0}.k-cdot .k-ico{width:16px;height:16px;font-size:9px}.k-ck-list{display:none;flex-wrap:wrap;gap:6px;margin-top:6px}.k-checks.open .k-ck-list{display:flex}.k-checks.open .k-ck-sum{background:none;padding-left:0}.k-checks:has(+.k-info-row){padding-right:36px}.k-checks+.k-info-row{margin-top:-25px}.k-ck{display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 5px;border-radius:var(--r-pill,999px);background:var(--soft);font-size:12.5px;font-weight:650;animation:k-in .4s cubic-bezier(.34,1.56,.64,1) both;white-space:nowrap}
  .k-ck b{color:var(--muted);font-weight:700}.k-ico{width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font:800 10px system-ui;color:#fff;background:var(--muted)}
  [data-tone=ok]>.k-ico{background:var(--tone-ok-solid)}[data-tone=warn]>.k-ico{background:var(--tone-warn-solid)}[data-tone=bad]>.k-ico{background:var(--tone-bad-solid)}
  [data-tone=wait]>.k-ico{background:none;border:2px solid var(--muted);border-top-color:transparent;animation:k-spinr 1s linear infinite}
  @keyframes k-spinr{to{transform:rotate(360deg)}}
  .k-cmp-row{display:grid;padding:8px 2px;border-top:1px solid var(--line);font-size:13.5px}.k-cmp-row:first-of-type{border-top:0}
  .k-cmp-row span{grid-area:1/1;transition:opacity .35s,filter .35s,transform .45s cubic-bezier(.34,1.4,.64,1)}
  .k-cmp.b .k-a,.k-cmp.a .k-b{opacity:0;filter:blur(5px);transform:translateY(4px)}.k-a{color:var(--muted)}
  .k-calc-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;border-top:1px solid var(--line);font-size:13.5px}.k-calc-row:first-of-type{border-top:0}
  .k-calc-row input{width:8ch;border:0;border-radius:var(--r-sm,10px);background:var(--soft);color:var(--text);font:650 14px system-ui;text-align:right;padding:6px 9px;outline:none;font-variant-numeric:tabular-nums}
  .k-calc-row output{font-size:17px;font-weight:750;font-variant-numeric:tabular-nums;color:var(--aur1)}.k-calc-row output.bump{animation:k-bump .4s cubic-bezier(.34,1.56,.64,1)}
  @keyframes k-bump{40%{transform:scale(1.15)}}
  .k-people{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px}
  .k-person{display:flex;gap:9px;align-items:flex-start;padding:8px;border-radius:var(--r-md,14px);background:var(--soft);animation:k-in .45s both;cursor:pointer}
  .k-av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font:700 11.5px system-ui;background:hsl(var(--h) 35% 30%);color:hsl(var(--h) 70% 85%);box-shadow:0 0 12px -3px hsl(var(--h) 80% 60% / .5)}
  .k-person b{display:block;font-size:var(--fs-sm,13px)}.k-person small{color:var(--muted);font-size:11.5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.k-person.open small{-webkit-line-clamp:unset}
  .k-person[data-tone=warn] .k-av{outline:2px solid var(--tone-warn-solid)}
  .k-steps{counter-reset:k;display:grid;gap:6px}.k-step{counter-increment:k;display:flex;gap:10px;align-items:flex-start;font-size:13.5px;animation:k-rise .4s both}
  .k-step::before{content:counter(k);flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font:750 11px system-ui;color:var(--canvas);background:linear-gradient(135deg,var(--aur1),var(--aur2))}
  .k-todo{display:flex;gap:10px;align-items:center;padding:7px 2px;font-size:13.5px;cursor:pointer;border-top:1px solid var(--line)}.k-todo:first-of-type{border-top:0}
  .k-box{flex:none;width:20px;height:20px;border-radius:var(--r-xs,6px);border:2px solid color-mix(in srgb,var(--muted) 60%,transparent);display:grid;place-items:center;transition:all .3s cubic-bezier(.34,1.56,.64,1)}
  .k-todo.done .k-box{background:linear-gradient(135deg,var(--aur1),var(--aur2));border-color:transparent;transform:scale(1.08)}.k-todo.done .k-box::after{content:"✓";color:#fff;font:800 11px system-ui}
  .k-todo.done span{color:var(--muted);text-decoration:line-through}
  .k-note{display:flex;gap:10px;padding:10px 12px;border-radius:var(--r-md,14px);font-size:13.5px;background:color-mix(in srgb,var(--aur1) 10%,var(--tile));animation:k-in .5s both}
  .k-note[data-tone=warn]{background:color-mix(in srgb,var(--tone-warn-solid) 14%,var(--tile))}.k-note[data-tone=bad]{background:color-mix(in srgb,var(--tone-bad-solid) 14%,var(--tile))}.k-note[data-tone=ok]{background:color-mix(in srgb,var(--tone-ok-solid) 14%,var(--tile))}
  .k-note>.k-ico{flex:none;margin-top:1px}
  .k-quote{margin:0;padding:6px 0 6px 14px;border-left:3px solid;border-image:linear-gradient(var(--aur1),var(--aur2)) 1;font-size:15px;font-style:italic;color:var(--text)}
  .k-quote cite{display:block;margin-top:4px;font-size:var(--fs-xs,12px);font-style:normal;color:var(--muted)}
  .k-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:10px;align-items:start}
  .k-gauge{display:flex;align-items:center;gap:14px}.k-gauge svg{width:92px;flex:none}
  .k-ring-bg{fill:none;stroke:var(--soft);stroke-width:9}.k-ring{fill:none;stroke-width:9;stroke-linecap:round;stroke-dasharray:1;transform:rotate(-90deg);transform-origin:50% 50%;animation:k-draw 1.2s cubic-bezier(.22,1,.36,1) both}
  .k-heat{display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,16px);grid-auto-columns:16px;gap:3px}.k-heat i{border-radius:4px;background:var(--soft);animation:k-in .3s both;cursor:pointer}
  .k-heat-wrap{display:grid;grid-template-columns:auto 1fr;gap:6px;align-items:start}.k-heat-days{display:grid;grid-template-rows:repeat(7,16px);gap:3px;font-size:9px;line-height:16px;color:var(--muted)}
  .k-ask{display:flex;flex-wrap:wrap;gap:6px}.k-ask button{border:1px solid var(--line);background:var(--tile);color:var(--text);font:650 13px system-ui;padding:8px 14px;border-radius:var(--r-pill,999px);cursor:pointer;transition:transform .2s cubic-bezier(.34,1.56,.64,1)}
  .k-ask button:active{transform:scale(.94)}.k-ask button.sent{background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 35%,var(--tile)),color-mix(in srgb,var(--aur2) 30%,var(--tile)))}
  .k-hand{position:fixed;z-index:20;left:0;top:0;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;pointer-events:none;opacity:0;background:radial-gradient(circle at 40% 35%,#fff 0,color-mix(in srgb,var(--aur1) 85%,#fff) 22%,color-mix(in srgb,var(--aur2) 55%,transparent) 55%,transparent 72%);filter:drop-shadow(0 0 8px var(--aur-glow));transition:transform .45s cubic-bezier(.34,1.3,.64,1),opacity .3s}
  .k-hand.on{opacity:.95}.k-hand.press{scale:.7}
  .k-ripple{position:fixed;z-index:19;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;border:1.5px solid var(--aur1);pointer-events:none;animation:k-rip .7s cubic-bezier(.2,.8,.2,1) forwards}
  @keyframes k-rip{from{opacity:.9;transform:scale(.4)}to{opacity:0;transform:scale(5)}}

  .k-board{display:grid;gap:6px}
  .k-tile{position:relative;display:flex;flex-direction:column;justify-content:space-between;min-width:0;padding:9px 10px;border-radius:var(--r-md,14px);background:var(--tile);cursor:pointer;overflow:hidden;animation:k-in .5s cubic-bezier(.34,1.4,.64,1) both;transition:transform .25s cubic-bezier(.34,1.56,.64,1);-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  .k-tile:active{transform:scale(.96)}
  .k-tile span{font-size:10.5px;font-weight:650;letter-spacing:.03em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .k-tile b{font-size:clamp(14px,4.6vw,21px);font-weight:750;letter-spacing:-.02em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
  .k-tile[data-tone=ok] b{color:var(--tone-ok)}.k-tile[data-tone=warn] b{color:var(--tone-warn)}.k-tile[data-tone=bad] b{color:var(--tone-bad)}
  .k-tile[data-tone=bad]::after,.k-tile[data-tone=warn]::after{content:"";position:absolute;top:8px;right:8px;width:7px;height:7px;border-radius:50%;background:currentColor;color:var(--tone-bad);box-shadow:0 0 0 0 currentColor;animation:k-ping 1.8s infinite}
  .k-tile[data-tone=warn]::after{color:var(--tone-warn)}
  .k-tile .k-mini{display:block;height:22px;margin-top:4px}.k-tile .k-mini svg{display:block;height:100%;width:100%;overflow:visible}
  .k-tile.more{align-items:center;justify-content:center;background:var(--soft)}.k-tile.more b{font-size:var(--fs-base,16px);color:var(--muted)}
  .k-board.k-settled>.k-tile{animation:none}.k-swap{opacity:.001}.k-tabs+div{transition:opacity .22s}
  .k-board>.k-tile{height:var(--th,74px);transition:transform .25s cubic-bezier(.34,1.56,.64,1),opacity .35s,box-shadow .35s}
  .k-board.has-open>.k-tile:not(.on){opacity:.5}
  .k-board>.k-tile.on{opacity:1;background:color-mix(in srgb,var(--aur1) 13%,var(--tile));box-shadow:var(--lit-1),0 0 0 1.5px color-mix(in srgb,var(--aur1) 70%,transparent),0 8px 22px -10px var(--aur-glow,#0008)}
  .k-tile-open{grid-column:1/-1;position:relative;height:0;overflow:hidden;border-radius:var(--r-md,14px);background:var(--tile);transition:height .42s cubic-bezier(.22,1,.36,1),margin .42s cubic-bezier(.22,1,.36,1);margin:-6px 0 0}
  .k-tile-open.open{margin:0}
  .k-tile-open>.k-tile-in{display:grid;gap:10px;align-content:start;padding:12px 10px 10px;opacity:0;transform:translateY(-8px);transition:opacity .3s .08s,transform .42s cubic-bezier(.22,1,.36,1)}
  .k-tile-open.open>.k-tile-in{opacity:1;transform:none}
  .k-tile-open::before{content:"";position:absolute;top:0;left:var(--cx,50%);width:22px;height:3px;margin-left:-11px;border-radius:0 0 3px 3px;background:var(--aur1);opacity:.9}
  .k-sheet-back{position:fixed;inset:0;z-index:30;background:color-mix(in srgb,var(--canvas) 55%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .3s}
  .k-sheet-back.on{opacity:1}
  .k-sheet{position:fixed;inset:6px 4px;z-index:31;display:flex;flex-direction:column;border-radius:var(--r-lg,20px);background:var(--canvas);box-shadow:0 20px 50px -12px #000a,0 0 0 1px var(--line);transform-origin:var(--ox,50%) var(--oy,50%);transform:scale(.3);opacity:0;transition:transform .5s cubic-bezier(.34,1.25,.64,1),opacity .25s}
  .k-sheet.on{transform:none;opacity:1}
  .k-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px 4px}.k-sheet-head b{font-size:15px}
  .k-sheet-x{width:30px;height:30px;border:0;border-radius:50%;background:var(--soft);color:var(--muted);font:700 15px system-ui;cursor:pointer}
  .k-sheet-body{flex:1;overflow:auto;padding:4px 10px 12px;display:grid;gap:10px;align-content:start;overscroll-behavior:contain}

  .k-info-row{display:flex;justify-content:flex-end;margin-top:0;padding-top:2px}.k-know-inline{display:grid;gap:10px;padding:2px 0 6px;overflow:hidden;opacity:0;transform:translateY(-6px);transition:opacity .25s,transform .35s cubic-bezier(.34,1.3,.64,1)}.k-know-inline.open{opacity:1;transform:none}.k-info.on{background:var(--soft)}
  .k-info{width:28px;height:28px;border-radius:50%;border:1px solid transparent;cursor:pointer;color:var(--muted);font:italic 700 13px Georgia,serif;background:linear-gradient(var(--tile),var(--tile)) padding-box,conic-gradient(from var(--r,0deg),var(--aur1),var(--aur2),var(--aur3),var(--aur4),var(--aur1)) border-box;animation:k-spin 8s linear infinite;transition:transform .25s cubic-bezier(.34,1.56,.64,1)}
  .k-info:active{transform:scale(.9)}
  /* one light for everything: the chat sends --lx/--ly; lit edge faces it, shadows fall away from it */
  :root{--tone-ok:#3fbf7f;--tone-warn:#f0a030;--tone-bad:#ff6b5f;--tone-ok-solid:#2f9d63;--tone-warn-solid:#d08a18;--tone-bad-solid:#d4382c;--lx:-.55;--ly:-.8;--hi:#ffffff26;--hi-soft:#ffffff12;--lo:#00000066;--sh1:#00000080;--sh2:#00000066;--sh3:#0000008c}
  .k-light{--hi:#ffffffcc;--hi-soft:#ffffff66;--lo:#1a20401f;--sh1:#1a204029;--sh2:#1a20401f;--sh3:#1a204029}
  .k-card,.k-stat,.k-tile,.k-fold,.k-row,.k-seg button,.k-info{--lit-1:inset calc(var(--lx)*-1px) calc(var(--ly)*-1px) 0 0 var(--hi),inset calc(var(--lx)*1px) calc(var(--ly)*1px) 0 0 var(--lo);box-shadow:var(--lit-1),calc(var(--lx)*-1px) calc(var(--ly)*-1px) 2px var(--sh1),calc(var(--lx)*-8px) calc(var(--ly)*-8px) 16px -6px var(--sh2),calc(var(--lx)*-18px) calc(var(--ly)*-18px) 30px -14px var(--sh3);transition:transform .35s cubic-bezier(.22,1,.36,1),box-shadow .35s}
  .k-row,.k-seg button,.k-info,.k-card .k-card,.k-fold .k-card,.k-sheet-body .k-card{box-shadow:var(--lit-1),calc(var(--lx)*-1px) calc(var(--ly)*-1px) 2px var(--sh1),calc(var(--lx)*-5px) calc(var(--ly)*-5px) 10px -4px var(--sh2)}
  .k-tile:hover,.k-stat:hover{transform:translateY(-2px);box-shadow:var(--lit-1),calc(var(--lx)*-2px) calc(var(--ly)*-2px) 4px var(--sh1),calc(var(--lx)*-14px) calc(var(--ly)*-14px) 28px -8px var(--sh2),calc(var(--lx)*-32px) calc(var(--ly)*-32px) 60px -20px var(--sh3)}
  .k-tile:active,.k-stat:active{transform:translateY(0) scale(.985)}
  @media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  const st = document.createElement("style"); st.textContent = css; document.head.append(st);
  addEventListener("message", (e) => { const l = e.data && e.data.ctLight; if (!l) return; const r = document.documentElement.style; r.setProperty("--lx", l.x.toFixed(3)); r.setProperty("--ly", l.y.toFixed(3)); });
  try { parent.postMessage({ ctLightAsk: 1 }, "*"); } catch {}
  document.documentElement.classList.toggle("k-light", getComputedStyle(document.documentElement).colorScheme.startsWith("light"));

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (s) => typeof s === "number" ? s : parseFloat(String(s).replace(/[^\d.-]/g, ""));
  const unit = (s) => { const m = String(s).trim().match(/^([^\d-]*)-?[\d,]*\.?\d+(.*)$/); return m ? [m[1], m[2]] : ["", ""]; };
  const fnum = (v, u = ["", ""]) => { if (!isFinite(v)) return "—"; const a = Math.abs(v), money = /^[$€£]/.test(u[0]); const s = money && Math.round(v) !== v ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : a >= 1000 ? Math.round(v).toLocaleString() : String(Math.round(v * 100) / 100); return u[0] + s + u[1]; };
  const nice = (v) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
  let mount = null; // the kit loads in <head>; until a card redirects it, things go into <body>
  const roomCall = (msg) => new Promise((ok, fail) => {
    const req = Math.random().toString(36).slice(2);
    const on = (e) => { if (e.data?.ctRoom !== req) return; removeEventListener("message", on); clearTimeout(t); e.data.error ? fail(Object.assign(new Error(e.data.error), { status: e.data.status, data: e.data.data })) : ok(e.data.data); };
    const t = setTimeout(() => { removeEventListener("message", on); fail(new Error("No answer from the laptop")); }, 8000);
    addEventListener("message", on); parent.postMessage({ ctView: window.__VIEW_ID, room: { req, ...msg } }, "*");
  });
  const add = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); const n = t.content.firstElementChild; (mount || document.body).append(t.content); return n; };
  const tip = (() => { let el; return { show(e, text) { if (!el) { el = document.createElement("div"); el.className = "k-tip"; document.body.append(el); } el.textContent = text; el.style.left = e.clientX + "px"; el.style.top = e.clientY + "px"; el.hidden = false; clearTimeout(el.t); el.t = setTimeout(() => (el.hidden = true), 2400); } }; })();
  document.addEventListener("pointerdown", (e) => { const m = e.target.closest("[data-tip]"); if (!m) return; tip.show(e, m.dataset.tip); const host = m.closest(".k-chart"); if (host) { host.querySelectorAll(".on").forEach((n) => n.classList.remove("on")); m.classList.add("on"); host.classList.add("k-has-on"); } });
  document.addEventListener("click", (e) => { const r = e.target.closest(".k-row"); if (r && !e.target.closest("button,a,input")) r.classList.toggle("open"); });
  const S = (k) => `var(--s${(k % 8) + 1})`;
  // A sheet that zooms out of whatever was tapped and fills the view (never the page): detail lives here, not below.
  function openSheet(title, build, from) {
    const r = from.getBoundingClientRect(), back = document.createElement("div"), sh = document.createElement("div");
    back.className = "k-sheet-back"; sh.className = "k-sheet"; sh.style.setProperty("--ox", `${r.left + r.width / 2}px`); sh.style.setProperty("--oy", `${r.top + r.height / 2}px`);
    sh.innerHTML = `<div class="k-sheet-head"><b>${esc(title)}</b><button class="k-sheet-x" aria-label="Close">×</button></div><div class="k-sheet-body"></div>`;
    document.body.append(back, sh);
    const body = sh.lastElementChild, prev = mount; mount = body; try { build(body); } finally { mount = prev; }
    requestAnimationFrame(() => { back.classList.add("on"); sh.classList.add("on"); });
    try { parent.postMessage({ ctView: ID, sheet: 1 }, "*"); } catch {}
    const close = () => { back.classList.remove("on"); sh.classList.remove("on"); setTimeout(() => { back.remove(); sh.remove(); if (!document.querySelector(".k-sheet")) try { parent.postMessage({ ctView: ID, sheet: 0 }, "*"); } catch {} }, 450); };
    back.onclick = close; sh.querySelector(".k-sheet-x").onclick = close; return close;
  }

  const kit = {
    esc, num, fnum,
    /** big gradient heading (+ optional muted subline) */
    title(t, sub) { add(`<h1 class="k-title">${esc(t)}</h1>`); if (sub) add(`<p class="k-sub">${esc(sub)}</p>`); },
    /** stat tiles: [["85","commits"],["-$148","checking","bad"]] */
    stats(items) { const n = items.length, c = n <= 3 ? n : n === 4 ? 2 : 3, cw = Math.min(n, 4) === 4 && n % 4 ? 3 : Math.min(n, 4); return add(`<div class="k-stats" data-n="${n}" style="--c:${c};--cw:${n <= 4 ? n : cw}">${items.map(([v, l, tone], i) => `<div class="k-stat" data-tone="${tone || ""}" style="animation-delay:${i * 60}ms"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("")}</div>`); },
    /** a card; body may be html string or a function that builds inside it. opts.glow adds the living rim */
    card(heading, body, opts = {}) {
      const c = add(`<div class="k-card${opts.glow ? " k-glow" : ""}">${heading ? `<h3>${esc(heading)}</h3>` : ""}</div>`);
      if (typeof body === "function") { const prev = mount; mount = c; body(); mount = prev; } else if (body) c.insertAdjacentHTML("beforeend", body);
      return c;
    },
    /** bullet list inside a card */
    list(items, heading) { return kit.card(heading, `<ul style="margin:0;padding-left:18px">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`); },
    /** rows: [{title, meta, detail, tone}] — tap a row to expand its detail */
    rows(items) { const wrap = add(`<div></div>`); wrap.innerHTML = items.map((r, i) => `<div class="k-row" style="animation-delay:${Math.min(i, 12) * 35}ms"><span class="k-dot" data-tone="${r.tone || ""}"></span><p>${esc(r.title)}</p><small>${esc(r.meta ?? "")}</small>${r.detail ? `<div class="k-detail">${esc(r.detail)}</div>` : ""}</div>`).join(""); return wrap; },
    /** grouped timeline: items [{group, title, meta, detail, tone}] with a chip filter per group */
    timeline(items, opts = {}) {
      const groups = [...new Set(items.map((x) => x.group))]; let sel = null;
      const box = kit.card(opts.heading || "");
      const chips = document.createElement("div"); chips.className = "k-chips"; box.append(chips);
      const list = document.createElement("div"); box.append(list);
      const paint = () => {
        chips.innerHTML = groups.map((g) => `<button class="k-chip${sel === g ? " on" : ""}" data-g="${esc(g)}">${esc(g)}</button>`).join("");
        const shown = groups.filter((g) => !sel || g === sel); // groups appear in the order given
        list.innerHTML = shown.map((g) => `<div class="k-group">${esc(g)}</div>` + items.filter((x) => x.group === g).map((r, i) => `<div class="k-row" style="animation-delay:${Math.min(i, 10) * 30}ms"><span class="k-dot" data-tone="${r.tone || ""}"></span><p>${esc(r.title)}</p><small>${esc(r.meta ?? "")}</small>${r.detail ? `<div class="k-detail">${esc(r.detail)}</div>` : ""}</div>`).join("")).join("");
      };
      chips.addEventListener("click", (e) => { const b = e.target.closest(".k-chip"); if (!b) return; sel = sel === b.dataset.g ? null : b.dataset.g; paint(); });
      paint(); return box;
    },
    /** chart(type "bar"|"line"|"donut", heading, rows [[label, v1, v2…]], {series:[names], onSelect(label)}) */
    chart(type, heading, rows, opts = {}) {
      const series = opts.series || ["Value"], u = unit(rows[0]?.[1] ?? ""), vals = rows.map((r) => series.map((_, k) => num(r[k + 1])));
      type = kit.chartType(type, rows, vals, series);
      const c = kit.card(heading); c.classList.add("k-chart");
      if (series.length > 1) c.insertAdjacentHTML("beforeend", `<div class="k-legend">${series.map((s, k) => `<span><i style="background:${S(k)}"></i>${esc(s)}</span>`).join("")}</div>`);
      if (type === "donut") {
        const vs = vals.map((v) => Math.max(0, v[0])), tot = vs.reduce((a, b) => a + b, 0) || 1; let a0 = -Math.PI / 2, p = "";
        const pt = (r, a) => `${(90 + r * Math.cos(a)).toFixed(2)},${(90 + r * Math.sin(a)).toFixed(2)}`;
        vs.forEach((v, i) => { const a1 = a0 + (v / tot) * Math.PI * 2, s = a0 + 0.025, e = Math.max(s + 0.001, a1 - 0.025), L = e - s > Math.PI ? 1 : 0; p += `<path class="k-slice" style="animation-delay:${i * 80}ms" fill="${S(i)}" d="M${pt(70, s)} A70,70 0 ${L} 1 ${pt(70, e)} L${pt(46, e)} A46,46 0 ${L} 0 ${pt(46, s)}Z" data-tip="${esc(rows[i][0])}: ${esc(fnum(v, u))} · ${Math.round((v / tot) * 100)}%"/>`; a0 = a1; });
        c.insertAdjacentHTML("beforeend", `<div style="display:flex;align-items:center;gap:14px"><svg class="k-svg" viewBox="0 0 180 180" style="width:140px;flex:none">${p}<text x="90" y="88" text-anchor="middle" style="font:750 20px system-ui;fill:var(--text)">${esc(fnum(tot, u))}</text><text x="90" y="105" text-anchor="middle" class="k-axis">total</text></svg><div class="k-legend" style="flex-direction:column;flex:1">${rows.map((r, i) => `<span style="display:flex"><span><i style="background:${S(i)}"></i>${esc(r[0])}</span><b style="margin-left:auto;color:var(--text)">${esc(fnum(vs[i], u))}</b></span>`).join("")}</div></div>`);
        return c;
      }
      if (type === "bar" && series.length === 1 && (rows.length > 7 || rows.some((r) => String(r[0]).length > Math.floor(48 / rows.length)))) {
        const vs = vals.map((v) => v[0]), top = Math.max(...vs.map(Math.abs), 1);
        c.insertAdjacentHTML("beforeend", `<div class="k-hbars">${rows.map((r, i) => `<div class="k-hbar" data-label="${esc(r[0])}" data-tip="${esc(r[0])}: ${esc(fnum(vs[i], u))}" style="animation-delay:${i * 45}ms"><span>${esc(r[0])}</span><b>${esc(fnum(vs[i], u))}</b><i><s style="width:${Math.max(2, (Math.abs(vs[i]) / top) * 100)}%"></s></i></div>`).join("")}</div>`);
        if (opts.onSelect) c.addEventListener("pointerdown", (e) => { const b = e.target.closest("[data-label]"); if (b) opts.onSelect(b.dataset.label); });
        return c;
      }
      const W = 360, H = 190, L = 36, R = 8, T = 14, B = 24, pw = W - L - R, ph = H - T - B, all = vals.flat().filter(isFinite);
      const span = Math.max(...all) - Math.min(...all), pad = type === "line" ? span * 0.15 || 1 : 0, zero = type !== "line" || Math.min(...all) <= 0 || Math.min(...all) < span * 0.5;
      const lo = zero ? Math.min(0, ...all) : Math.min(...all) - pad, hi = zero ? Math.max(0, ...all) : Math.max(...all) + pad, stp = nice((hi - lo || 1) / 3), mn = Math.floor(lo / stp) * stp, mx = Math.ceil(hi / stp) * stp || stp, y = (v) => T + ph - ((v - mn) / (mx - mn)) * ph;
      let g = ""; for (let v = mn; v <= mx + stp / 2; v += stp) g += `<line class="k-grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="k-axis" x="${L - 5}" y="${y(v) + 3}" text-anchor="end">${esc(fnum(v, [u[0], u[1].length <= 2 ? u[1] : ""]))}</text>`;
      const n = rows.length, sw = pw / n, every = Math.ceil(n / 7); let m = "";
      rows.forEach((r, i) => { if (i % every === 0 || i === n - 1) m += `<text class="k-axis" x="${L + sw * (i + 0.5)}" y="${H - 7}" text-anchor="middle">${esc(String(r[0]).slice(0, 8))}</text>`; });
      if (type === "bar") {
        const gw = sw * 0.72, bw = Math.max(3, gw / series.length - 2), showVals = series.length === 1 && n <= 8;
        rows.forEach((r, i) => series.forEach((s, k) => { const v = vals[i][k]; if (!isFinite(v)) return; const x = L + sw * i + (sw - gw) / 2 + k * (bw + 2), y0 = y(Math.max(0, v)), h = Math.max(1, Math.abs(y(v) - y(0)));
          m += `<path class="k-barm" data-label="${esc(r[0])}" style="animation-delay:${i * 45}ms" fill="${S(k)}" d="M${x},${y0 + h} V${y0 + Math.min(4, h)} q0,-4 4,-4 h${Math.max(0, bw - 8)} q4,0 4,4 V${y0 + h}Z" data-tip="${esc(r[0])}${series.length > 1 ? " · " + esc(s) : ""}: ${esc(fnum(v, u))}"/>`;
          if (showVals) m += `<text class="k-val" x="${x + bw / 2}" y="${y0 - 5}" text-anchor="middle">${esc(fnum(v, u))}</text>`; }));
      } else series.forEach((s, k) => {
        const pts = rows.map((r, i) => [L + sw * (i + 0.5), y(vals[i][k]), r[0], vals[i][k]]), d = pts.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join(" ");
        m += `<path class="k-line" pathLength="1" stroke="${S(k)}" d="${d}"/>` + pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="9" fill="transparent" data-tip="${esc(p[2])}${series.length > 1 ? " · " + esc(s) : ""}: ${esc(fnum(p[3], u))}"/>`).join("");
        const lp = pts.at(-1); m += `<circle cx="${lp[0]}" cy="${lp[1]}" r="4" fill="${S(k)}"/><text class="k-val" x="${lp[0] - 6}" y="${lp[1] - 8}" text-anchor="end">${esc(fnum(lp[3], u))}</text>`;
      });
      c.insertAdjacentHTML("beforeend", `<svg class="k-svg" viewBox="0 0 ${W} ${H}">${g}${zero ? `<line class="k-base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>` : ""}${m}</svg>`);
      if (opts.onSelect) c.addEventListener("pointerdown", (e) => { const b = e.target.closest("[data-label]"); if (b) opts.onSelect(b.dataset.label); });
      return c;
    },
    /** Chart picker (owner, Dec 27): the shape has to fit the data, whatever was asked for. A donut is a share of one whole (one series, no negatives, ≤8 parts);
     *  a line needs 3+ points; many time-ordered points read better as a line than as bars. */
    chartType(type, rows, vals, series) {
      const n = rows.length, flat = vals.flat().filter(Number.isFinite);
      const timeish = rows.every((r) => /^(\d{1,2}(:\d\d)?\s*[ap]m?|\d{1,2}[ap]|\d{1,2}:\d\d|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{4}-\d\d(-\d\d)?|\d{1,2}\/\d{1,2}|w(ee)?k\s*\d+|q[1-4])/i.test(String(r[0]).trim()));
      if (type === "donut" && (series.length > 1 || flat.some((v) => v < 0) || n > 8 || n < 2)) type = "bar";
      if (type === "line" && n < 3) type = "bar";
      if (type === "bar" && timeish && n >= 12) type = "line";
      return type;
    },
    /** progress bar with label: progress("Sign-ins", 1, 4) */
    progress(label, done, total) { return kit.card("", `<div style="display:flex;justify-content:space-between;font-size:var(--fs-sm,13px);margin-bottom:6px"><b>${esc(label)}</b><span style="color:var(--muted)">${done} of ${total}</span></div><div class="k-bar"><i style="width:${Math.round((done / Math.max(1, total)) * 100)}%"></i></div>`); },
    /** tabs: tabs({"Work": () => {...}, "Home": () => {...}}) — each builds its panel lazily */
    tabs(panels) {
      const names = Object.keys(panels), box = kit.card("");
      box.insertAdjacentHTML("beforeend", `<div class="k-tabs">${names.map((n, i) => `<button class="${i ? "" : "on"}">${esc(n)}</button>`).join("")}</div><div></div>`);
      const body = box.lastElementChild, show = (i, glide = true) => { box.querySelectorAll(".k-tabs button").forEach((b, k) => b.classList.toggle("on", k === i));
        const from = body.offsetHeight; body.style.height = glide && from ? from + "px" : ""; body.innerHTML = ""; body.classList.add("k-swap"); const prev = mount; mount = body; panels[names[i]](); mount = prev;
        if (glide && from) { body.style.height = "auto"; const to = body.offsetHeight; body.style.height = from + "px"; void body.offsetHeight; body.style.transition = "height .32s cubic-bezier(.22,1,.36,1)"; body.style.height = to + "px";
          setTimeout(() => { body.style.height = ""; body.style.transition = ""; }, 340); } requestAnimationFrame(() => body.classList.remove("k-swap")); };
      box.querySelector(".k-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show([...b.parentNode.children].indexOf(b)); });
      show(0); return box;
    },
    /** sortable, searchable table: table(["Name","Hours"], rows, {search:true}) */
    table(head, rows, opts = {}) {
      const box = kit.card(opts.heading || ""); let sortK = -1, dir = 1, q = "";
      if (opts.search) { box.insertAdjacentHTML("beforeend", `<input class="k-search" placeholder="Search">`); box.querySelector("input").addEventListener("input", (e) => { q = e.target.value.toLowerCase(); paint(); }); }
      const t = document.createElement("table"); t.className = "k-table"; box.append(t);
      const paint = () => {
        let rs = rows.filter((r) => !q || r.join(" ").toLowerCase().includes(q));
        if (sortK >= 0) rs = rs.slice().sort((a, b) => { const x = num(a[sortK]), y2 = num(b[sortK]); return (isFinite(x) && isFinite(y2) ? x - y2 : String(a[sortK]).localeCompare(String(b[sortK]))) * dir; });
        t.innerHTML = `<tr>${head.map((h, k) => `<th data-k="${k}">${esc(h)}${sortK === k ? (dir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr>` + rs.map((r, i) => `<tr style="animation-delay:${Math.min(i, 12) * 25}ms">${r.map((c, k) => `<td data-l="${esc(head[k] ?? "")}"${k === ti ? ' class="k-ti"' : ""}>${esc(c)}</td>`).join("")}</tr>`).join("");
        fit();
      };
      // Too wide for the screen (phone): each row becomes a small card, title on top, "label value" lines under it. Never cut off to the right.
      const textLen = (k) => rows.filter((r) => /[a-z]{3}/i.test(String(r[k] ?? ""))).length > rows.length / 2 ? rows.reduce((a, r) => a + String(r[k] ?? "").length, 0) : -1;
      const ti = head.reduce((best, _, k) => (textLen(k) > textLen(best) ? k : best), 0); // the wordiest column (e.g. item name) titles each card
      const fit = () => { t.classList.remove("k-stack"); if (t.scrollWidth > box.clientWidth + 1) t.classList.add("k-stack"); };
      if (typeof ResizeObserver === "function") { let w = 0; new ResizeObserver(() => { if (box.clientWidth !== w) { w = box.clientWidth; fit(); } }).observe(box); }
      t.addEventListener("click", (e) => { const th = e.target.closest("th"); if (!th) return; const k = +th.dataset.k; dir = sortK === k ? -dir : 1; sortK = k; paint(); });
      paint(); return box;
    },
    /** chips: tags; pass onPick to make them filters */
    chips(items, onPick) { const box = add(`<div class="k-chips">${items.map((x) => `<button class="k-chip">${esc(x)}</button>`).join("")}</div>`); if (onPick) box.addEventListener("click", (e) => { const b = e.target.closest(".k-chip"); if (!b) return; box.querySelectorAll(".on").forEach((n) => n !== b && n.classList.remove("on")); b.classList.toggle("on"); onPick(b.classList.contains("on") ? b.textContent : null); }); return box; },
    /** flow diagram from "A -> B: label" lines */
    flow(lines, heading) {
      const N = new Map(), E = []; const nd = (t) => { t = t.trim(); if (!N.has(t)) N.set(t, { t, i: N.size, l: 0, inn: [] }); return N.get(t); };
      for (const ln of lines) { const [ch, lab = ""] = ln.split(":").map((x) => x.trim()); const ps = ch.split(/\s*-+>\s*/); if (ps.length < 2) { nd(ps[0]); continue; } for (let k = 0; k < ps.length - 1; k++) { const a = nd(ps[k]), b = nd(ps[k + 1]); E.push({ a, b, lab: k === ps.length - 2 ? lab : "" }); b.inn.push(a); } }
      for (let p = 0; p < N.size; p++) { let ch = false; for (const e of E) if (e.b.l < e.a.l + 1 && e.a.l + 1 < N.size) { e.b.l = e.a.l + 1; ch = true; } if (!ch) break; }
      const ly = []; for (const n of N.values()) (ly[n.l] ??= []).push(n); const cw = (t) => Math.min(150, 22 + t.length * 6.4); let W = 200;
      ly.forEach((r) => { if (r) W = Math.max(W, r.reduce((a, n) => a + cw(n.t), 0) + 14 * (r.length - 1)); }); W += 16; const labW = Math.max(0, ...E.map((e) => e.lab.length * 5.6)); W = Math.max(W, 2 * (labW + 10));
      ly.forEach((r, k) => { if (!r) return; if (k) r.sort((p, q) => (p.inn[0]?.cx ?? 0) - (q.inn[0]?.cx ?? 0)); let x = (W - (r.reduce((a, n) => a + cw(n.t), 0) + 14 * (r.length - 1))) / 2; r.forEach((n) => { n.w = cw(n.t); n.x = x; n.cx = x + n.w / 2; n.y = 8 + k * 76; x += n.w + 14; }); });
      const H = 8 + ly.length * 76 - 46 + 8; let s = `<defs><marker id="ka" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L8,4L0,8z" fill="var(--muted)"/></marker></defs>`;
      E.forEach((e, k) => { const y1 = e.a.y + 30, y2 = e.b.y; s += `<path class="k-edge" style="animation-delay:${k * 110 + 200}ms" pathLength="1" marker-end="url(#ka)" d="M${e.a.cx},${y1} C${e.a.cx},${(y1 + y2) / 2} ${e.b.cx},${(y1 + y2) / 2} ${e.b.cx},${y2 - 2}"/>`; if (e.lab) s += `<text class="k-axis" x="${(e.a.cx + e.b.cx) / 2 + 4}" y="${(y1 + y2) / 2}">${esc(e.lab)}</text>`; });
      for (const n of N.values()) s += `<g class="k-node" style="animation:k-in .5s ${n.l * 130}ms both"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="30" rx="10"/><text x="${n.cx}" y="${n.y + 19}" text-anchor="middle">${esc(n.t)}</text></g>`;
      return kit.card(heading, `<svg class="k-svg" viewBox="0 0 ${W} ${H}" style="max-height:420px;width:min(100%,${Math.round(W * 1.15)}px);margin:0 auto">${s}</svg>`);
    },
    /** proof badges: checks([["ok","Tests","373"],["wait","Live","after reply"]]) — tones ok/warn/bad/wait */
    checks(items) {
      const ic = { ok: "✓", warn: "!", bad: "×", wait: "" }, rank = { bad: 0, warn: 1, wait: 2, ok: 3 };
      const pill = ([t, l, v], i) => `<span class="k-ck" data-tone="${t}" style="animation-delay:${i * 40}ms"><span class="k-ico">${ic[t] ?? "i"}</span>${esc(l)}${v ? ` <b>${esc(v)}</b>` : ""}</span>`;
      const open = items.filter(([t]) => t !== "ok").sort((a, b) => (rank[a[0]] ?? 3) - (rank[b[0]] ?? 3)), ok = items.length - open.length;
      const dots = [...items].sort((a, b) => (rank[a[0]] ?? 3) - (rank[b[0]] ?? 3)).slice(0, 4).map(([t]) => `<span class="k-cdot" data-tone="${t}"><span class="k-ico">${ic[t] ?? "i"}</span></span>`).join("");
      const text = open.length ? `${open.map(([, l, v]) => `<b>${esc(l)}</b>${v ? ` ${esc(v)}` : ""}`).join(" · ")}${ok ? ` <i>+${ok} ok</i>` : ""}` : `<b>${esc(items.map(([, l]) => l).join(" · "))}</b>`;
      const box = add(`<div class="k-checks"><button type="button" class="k-ck-sum" aria-expanded="false"><span class="k-cdots">${dots}</span><span class="k-ck-text">${text}</span></button><div class="k-ck-list">${items.map(pill).join("")}</div></div>`);
      box.firstElementChild.addEventListener("click", () => { const on = box.classList.toggle("open"); box.firstElementChild.setAttribute("aria-expanded", on); });
      return box;
    },
    /** before/now switch: compare([["old","new"],…], {a:"Before", b:"Now"}) — hold to peek at before */
    compare(rows, opts = {}) {
      const c = kit.card(opts.heading || ""); c.classList.add("k-cmp", "b");
      c.insertAdjacentHTML("beforeend", `<div class="k-tabs"><button data-s="a">${esc(opts.a || "Before")}</button><button data-s="b" class="on">${esc(opts.b || "Now")}</button></div>${rows.map(([x, y]) => `<div class="k-cmp-row"><span class="k-a">${esc(x)}</span><span class="k-b">${esc(y)}</span></div>`).join("")}`);
      const set = (side) => { c.classList.toggle("a", side === "a"); c.classList.toggle("b", side !== "a"); c.querySelectorAll(".k-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.s === side)); };
      c.querySelector(".k-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) set(b.dataset.s); });
      let hold; c.addEventListener("pointerdown", (e) => { if (e.target.closest(".k-tabs")) return; hold = setTimeout(() => set("a"), 220); });
      addEventListener("pointerup", () => { if (hold) { clearTimeout(hold); hold = 0; if (c.classList.contains("a") && !c.querySelector('[data-s="a"].on')) set("b"); else if (c.classList.contains("a")) set("b"); } });
      return c;
    },
    /** live calculator: calc([["Hours",40],["Rate","$15"],["= Pay","Hours * Rate"],["= Monthly","Pay * 4.33","$"]]) */
    calc(rows, heading) {
      const c = kit.card(heading || "");
      c.insertAdjacentHTML("beforeend", rows.map(([n, v, u]) => n.startsWith("=") ? `<div class="k-calc-row" data-out="${esc(n.slice(1).trim())}" data-expr="${esc(v)}" data-u="${esc(u || "")}"><span style="color:var(--muted)">${esc(n.slice(1).trim())}</span><output>—</output></div>` : `<label class="k-calc-row" data-in="${esc(n)}" data-u="${esc(unit(v)[0] || unit(v)[1] || "")}"><span>${esc(n)}</span><span>${unit(v)[0] ? `<i style="font-style:normal;color:var(--muted);margin-right:4px">${esc(unit(v)[0])}</i>` : ""}<input inputmode="decimal" value="${esc(num(v))}">${unit(v)[1] ? `<i style="font-style:normal;color:var(--muted);margin-left:4px">${esc(unit(v)[1])}</i>` : ""}</span></label>`).join(""));
      const run = () => { const vars = {}, us = {};
        c.querySelectorAll(".k-calc-row").forEach((r) => {
          if (r.dataset.in) { vars[r.dataset.in] = num(r.querySelector("input").value); us[r.dataset.in] = r.dataset.u; return; }
          let ex = r.dataset.expr; Object.keys(vars).sort((a, b) => b.length - a.length).forEach((k) => { ex = ex.split(k).join(`(${vars[k]})`); });
          let v = NaN; if (/^[\d\s().+\-*/%^,minaxroundbsqtfloceil]*$/i.test(ex)) { try { v = Function(`"use strict";const {min,max,round,abs,sqrt,floor,ceil}=Math;return (${ex.replace(/\^/g, "**")})`)(); } catch {} }
          vars[r.dataset.out] = v; const ref = Object.keys(us).find((k) => r.dataset.expr.includes(k) && us[k]); const u = r.dataset.u || us[ref] || ""; us[r.dataset.out] = u;
          const o = r.querySelector("output"), t = fnum(v, /^[$€£]/.test(u) ? [u, ""] : ["", u]); if (o.textContent !== t) { o.textContent = t; o.classList.remove("bump"); void o.offsetWidth; o.classList.add("bump"); }
        }); };
      c.addEventListener("input", run); run(); return c;
    },
    /** people: people([["Addison","values her insight","warn"],…]) — tap to read the whole note */
    people(items) { const hue = (n) => [...n].reduce((a, ch) => a + ch.charCodeAt(0) * 37, 0) % 360; const box = add(`<div class="k-people">${items.map(([n, note, tone], i) => `<div class="k-person" data-tone="${tone || ""}" style="animation-delay:${i * 50}ms"><span class="k-av" style="--h:${hue(n)}">${esc(n.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase())}</span><span><b>${esc(n)}</b><small>${esc(note || "")}</small></span></div>`).join("")}</div>`); box.addEventListener("click", (e) => e.target.closest(".k-person")?.classList.toggle("open")); return box; },
    /** numbered steps */
    steps(items, heading) { return kit.card(heading || "", `<div class="k-steps">${items.map((x, i) => `<div class="k-step" style="animation-delay:${i * 60}ms"><span>${esc(x).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")}</span></div>`).join("")}</div>`); },
    /** checklist you can tick (kept only while the view is open): todo(["Sign in to OnePay", ["Link iCloud", true]]) */
    todo(items, heading) { const c = kit.card(heading || "", items.map((x) => { const [t, d] = Array.isArray(x) ? x : [x, false]; return `<div class="k-todo${d ? " done" : ""}"><span class="k-box"></span><span>${esc(t)}</span></div>`; }).join("")); c.addEventListener("click", (e) => e.target.closest(".k-todo")?.classList.toggle("done")); return c; },
    /** callout: note("Text", "warn") — tones ok/warn/bad/info */
    note(text, tone = "info") { const ic = { ok: "✓", warn: "!", bad: "×", info: "i" }; return add(`<div class="k-note" data-tone="${tone}"><span class="k-ico" style="${tone === "info" ? "background:var(--aur1);color:var(--canvas)" : ""}">${ic[tone] ?? "i"}</span><span>${esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")}</span></div>`); },
    /** copyable code block */
    code(text, heading) { const c = kit.card(heading || "", `<pre class="k-code">${esc(text)}<button class="k-copy">Copy</button></pre>`); c.addEventListener("click", (e) => { const b = e.target.closest(".k-copy"); if (!b) return; parent.postMessage({ ctView: ID, copy: text }, "*"); b.textContent = "Copied"; b.classList.add("done"); setTimeout(() => { b.textContent = "Copy"; b.classList.remove("done"); }, 1400); }); return c; },
    /** pull quote */
    quote(text, who) { return add(`<blockquote class="k-quote">${esc(text)}${who ? `<cite>— ${esc(who)}</cite>` : ""}</blockquote>`); },
    /** side by side on wide screens, stacked on phones: grid(() => { kit.card(...); kit.card(...); }) */
    grid(build) { const g = add(`<div class="k-grid2"></div>`); const prev = mount; mount = g; build(); mount = prev; return g; },
    /** ring gauge: gauge("Sources live", 2, 5, "of 5 connected") */
    gauge(label, value, max = 100, sub = "") { const f = Math.max(0, Math.min(1, value / (max || 1))), tone = f >= 0.75 ? "var(--tone-ok)" : f >= 0.4 ? "var(--aur3)" : "var(--tone-bad)"; return kit.card("", `<div class="k-gauge"><svg viewBox="0 0 100 100"><circle class="k-ring-bg" cx="50" cy="50" r="40"/><circle class="k-ring" cx="50" cy="50" r="40" pathLength="1" stroke="${tone}" style="stroke-dasharray:${f} 1"/><text x="50" y="56" text-anchor="middle" style="font:750 20px system-ui;fill:var(--text)">${esc(String(value))}</text></svg><div><b style="font-size:15px">${esc(label)}</b><div style="color:var(--muted);font-size:12.5px">${esc(sub || `of ${max}`)}</div></div></div>`); },
    /** tiny inline trend line: spark([3,5,4,8]) returns svg html for use inside html()/cards */
    spark(vals, color = "var(--aur1)") { const mn = Math.min(...vals), mx = Math.max(...vals), w = 80, h = 22, pts = vals.map((v, i) => `${(i / Math.max(1, vals.length - 1)) * w},${h - ((v - mn) / (mx - mn || 1)) * h}`).join(" "); return `<svg viewBox="0 -2 ${w} ${h + 4}" width="${w}" height="${h}" style="overflow:visible"><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`; },
    /** calendar heat grid: heat({"2026-11-25": 8, …}, {heading, weeks:6, unit:"h"}) */
    heat(byDay, opts = {}) {
      const weeks = opts.weeks || 6, end = new Date(opts.end || Date.now()); end.setHours(12, 0, 0, 0); const start = new Date(end); start.setDate(end.getDate() - end.getDay() - (weeks - 1) * 7);
      const mx = Math.max(1, ...Object.values(byDay).map(Number)); let cells = "";
      for (let d = new Date(start), i = 0; i < weeks * 7; i++, d.setDate(d.getDate() + 1)) { const k = d.toISOString().slice(0, 10), v = +byDay[k] || 0, f = v / mx;
        cells += `<i data-tip="${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}: ${v ? esc(fnum(v, ["", opts.unit || ""])) : "—"}" style="animation-delay:${i * 8}ms;${v ? `background:color-mix(in srgb,var(--aur1) ${Math.round(25 + f * 75)}%,var(--soft))` : ""}"></i>`; }
      return kit.card(opts.heading || "", `<div class="k-heat-wrap"><div class="k-heat-days">${["S", "M", "T", "W", "T", "F", "S"].map((x) => `<span>${x}</span>`).join("")}</div><div class="k-heat">${cells}</div></div>`);
    },
    /** reply buttons inside a view: ask(["Fix OnePay", "Link iCloud"]) — a tap puts the text in your message box */
    // Saved data on the laptop (DATA_DIR/view-store/<ns>.json), through the chat page. Resolves to the whole namespace.
    /** this device: {id, kind:"phone"|"laptop"|"tablet", name}. Same view, different device → show different things. */
    /** synthesized game sounds (no files). kit.sfx("tap"|"tick"|"flip"|"deal"|"swoosh"|"coin"|"win"|"lose"|"alarm"|"start"). kit.sfx.muted = true to silence. */
    sfx: (() => {
      // Sound is acquired only for a requested effect, never for an ordinary tap or an idle view.
      let ac = null, idle = null, epoch = 0, requestedEpoch = -1, endAt = 0, muted = false, viewVisible = true, suspending = null;
      const sources = new Set();
      const release = () => {
        epoch++; clearTimeout(idle); idle = null; endAt = 0;
        for (const source of sources) { try { source.stop(); } catch {} }
        sources.clear(); play.ready = false;
        if (bus) { bus.master.disconnect?.(); bus.verb.disconnect?.(); bus = null; }
        if (ac && ac.state !== "closed") {
          try { const pending = ac.suspend(); suspending = pending; pending.catch(() => {}).finally(() => { if (suspending === pending) suspending = null; }); } catch {}
        }
      };
      const track = (source, end) => { sources.add(source); endAt = Math.max(endAt, end); source.onended = () => sources.delete(source); };
      const rest = () => { clearTimeout(idle); idle = setTimeout(release, Math.max(0, endAt + 1.2 - ac.currentTime) * 1000); };
      document.addEventListener("visibilitychange", () => { if (document.hidden) release(); });
      addEventListener("pagehide", release);
      addEventListener("message", e => { if (e.source === parent && typeof e.data?.ctVisible === "boolean") { viewVisible = e.data.ctVisible; if (!viewVisible) release(); } });
      // Mixing bus: everything → master gain → gentle compressor → speakers, with a short room reverb send.
      let bus = null;
      const mix = () => {
        if (bus) return bus;
        const master = ac.createGain(), comp = ac.createDynamicsCompressor(), verb = ac.createConvolver(), wet = ac.createGain();
        comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.003; comp.release.value = 0.15;
        const len = ac.sampleRate * 1.1, ir = ac.createBuffer(2, len, ac.sampleRate);
        for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3.2; }
        verb.buffer = ir; wet.gain.value = 0.18; master.gain.value = play.volume;
        master.connect(comp).connect(ac.destination); verb.connect(wet).connect(comp);
        return (bus = { master, verb });
      };
      const T = () => ac.currentTime;
      const env = (g, t, a, peak, d, sustain = 0.0001) => { g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(Math.max(sustain, 0.0001), t + a + d); };
      const out = (node, send = 0.3) => { const m = mix(); node.connect(m.master); if (send) { const s = ac.createGain(); s.gain.value = send; node.connect(s).connect(m.verb); } };
      // one partial: osc → gain envelope (optional pitch glide)
      const osc = (type, f, t, a, d, peak, f2, send) => { const o = ac.createOscillator(), g = ac.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + a + d); env(g, t, a, peak, d); o.connect(g); out(g, send); track(o, t + a + d + 0.05); o.start(t); o.stop(t + a + d + 0.05); };
      // filtered noise burst (bandpass/high/low), optional frequency sweep
      const nz = (t, dur, peak, type, f, f2, q = 1, send) => { const n = ac.createBufferSource(), len = Math.max(1, ac.sampleRate * dur), b = ac.createBuffer(1, len, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; n.buffer = b; const fl = ac.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur); fl.Q.value = q; const g = ac.createGain(); env(g, t, Math.min(0.004, dur / 4), peak, dur); n.connect(fl).connect(g); out(g, send); track(n, t + dur + 0.02); n.start(t); n.stop(t + dur + 0.02); };
      // metallic ring: inharmonic partials (bells, tumblers, coins)
      const ring = (t, base, ratios, d, peak, send = 0.4) => ratios.forEach((r, i) => osc("sine", base * r, t, 0.002, d / (1 + i * 0.6), peak / (1 + i * 0.8), 0, send));
      const S = {
        tap: () => { const t = T(); nz(t, 0.025, 0.25, "bandpass", 3200, 0, 2, 0); osc("sine", 1400, t, 0.001, 0.03, 0.05, 900, 0); },
        tick: () => { const t = T(); nz(t, 0.018, 0.3, "bandpass", 2400, 0, 6, 0.05); },
        click: () => { const t = T(); nz(t, 0.012, 0.22, "highpass", 4500, 0, 0.7, 0); osc("triangle", 2600, t, 0.0005, 0.012, 0.04, 0, 0); },
        clunk: () => { const t = T(); osc("sine", 110, t, 0.002, 0.18, 0.55, 55, 0.15); nz(t, 0.06, 0.5, "lowpass", 900, 200, 0.8, 0.1); ring(t + 0.005, 520, [1, 2.76, 5.4], 0.22, 0.12, 0.25); },
        decoy: () => { const t = T(); osc("sine", 150, t, 0.002, 0.1, 0.3, 90, 0.1); nz(t, 0.04, 0.32, "lowpass", 1200, 300, 0.8, 0.05); ring(t + 0.004, 610, [1, 2.4], 0.12, 0.08, 0.2); },
        flip: () => { const t = T(); nz(t, 0.09, 0.32, "bandpass", 1800, 4200, 1.2, 0.1); nz(t + 0.06, 0.03, 0.25, "highpass", 3000, 0, 0.8, 0.05); },
        deal: () => { const t = T(); nz(t, 0.16, 0.28, "bandpass", 900, 3200, 0.9, 0.12); nz(t + 0.14, 0.025, 0.3, "bandpass", 2200, 0, 3, 0.05); },
        swoosh: () => { const t = T(); nz(t, 0.32, 0.35, "bandpass", 400, 3000, 1.1, 0.25); },
        coin: () => { const t = T(); ring(t, 1568, [1, 2.0, 3.01, 4.17], 0.5, 0.14); ring(t + 0.075, 2093, [1, 2.0, 3.01], 0.7, 0.16); },
        win: () => { const t = T(); [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => { osc("triangle", f, t + i * 0.09, 0.01, 0.6, 0.12, 0, 0.45); osc("sine", f * 2, t + i * 0.09, 0.01, 0.4, 0.04, 0, 0.45); }); osc("sine", 1046.5 * 1.5, t + 0.42, 0.02, 0.9, 0.05, 0, 0.6); },
        lose: () => { const t = T(); [[392, 0], [349.2, 0.18], [311.1, 0.36], [261.6, 0.6]].forEach(([f, d]) => osc("triangle", f, t + d, 0.02, 0.45, 0.12, f * 0.97, 0.35)); },
        alarm: () => { const t = T(); for (let k = 0; k < 3; k++) { osc("sawtooth", 660, t + k * 0.24, 0.01, 0.2, 0.06, 990, 0.2); osc("square", 330, t + k * 0.24, 0.01, 0.2, 0.03, 495, 0.1); } },
        warn: () => { const t = T(); osc("sine", 220, t, 0.05, 0.5, 0.22, 180, 0.3); osc("sine", 233, t, 0.05, 0.5, 0.12, 190, 0.3); nz(t, 0.4, 0.08, "lowpass", 400, 120, 0.5, 0.2); },
        start: () => { const t = T(); [659.25, 880, 1318.5].forEach((f, i) => ring(t + i * 0.08, f, [1, 2.0, 3.0], 0.6, 0.1, 0.5)); },
        step: () => { const t = T(); nz(t, 0.05, 0.22, "lowpass", 500, 150, 1, 0.15); osc("sine", 90, t, 0.003, 0.08, 0.2, 60, 0.1); },
      };
      const play = (name) => {
        if (muted || play.volume === 0 || document.hidden || !viewVisible || !Object.hasOwn(S, name)) return;
        try {
          // Mobile browsers can discard an audio context while a page is in the background.
          if (ac?.state === "closed") { release(); ac = null; }
          // Ambient effects mix with music instead of taking the exclusive playback session.
          try { if (navigator.audioSession) navigator.audioSession.type = "ambient"; } catch {}
          ac ||= new (window.AudioContext || window.webkitAudioContext)();
          const current = epoch;
          requestedEpoch = current;
          const render = () => {
            if (current !== epoch || muted || play.volume === 0 || document.hidden || !viewVisible) {
              if (requestedEpoch !== epoch || muted || play.volume === 0 || document.hidden || !viewVisible) release();
              return;
            }
            try { S[name](); play.ready = true; rest(); } catch { release(); }
          };
          if (ac.state !== "running" || suspending) ac.resume().then(render).catch(() => {});
          else render();
        } catch {}
      };
      Object.defineProperty(play, "muted", { get: () => muted, set: v => { muted = !!v; if (muted) release(); } });
      play.ready = false; play.volume = 0.8;
      // Retain compatibility with games calling unlock(), without opening silent playback.
      play.unlock = () => play.ready;
      play.setVolume = (v) => { play.volume = Math.max(0, Math.min(1, Number(v) || 0)); if (bus) bus.master.gain.setTargetAtTime(play.volume, ac.currentTime, 0.02); if (!play.volume) release(); };
      play.names = Object.keys(S);
      return play;
    })(),
    /** screen effects over the whole view: kit.fx.burst(xOrEl, y, {color,count}), kit.fx.confetti(), kit.fx.shake(el, px), kit.fx.flash(color) */
    fx: (() => {
      let cv = null, g = null, parts = [], running = false;
      const ensure = () => { if (cv) return; cv = document.createElement("canvas"); cv.className = "k-fx"; document.body.append(cv); g = cv.getContext("2d"); const fit = () => { const d = devicePixelRatio || 1; cv.width = innerWidth * d; cv.height = Math.max(innerHeight, document.documentElement.scrollHeight) * d; cv.style.height = cv.height / d + "px"; g.setTransform(d, 0, 0, d, 0, 0); }; fit(); addEventListener("resize", fit); new ResizeObserver(fit).observe(document.body); };
      const loop = () => { g.clearRect(0, 0, cv.width, cv.height); parts = parts.filter((p) => (p.life -= 1 / 60) > 0); for (const p of parts) { p.vy += p.g; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr; g.globalAlpha = Math.min(1, p.life / p.max * 1.4); g.fillStyle = p.c; g.save(); g.translate(p.x, p.y); g.rotate(p.rot); p.sq ? g.fillRect(-p.r, -p.r / 2, p.r * 2, p.r) : (g.beginPath(), g.arc(0, 0, p.r, 0, 7), g.fill()); g.restore(); } g.globalAlpha = 1; if (parts.length) requestAnimationFrame(loop); else running = false; };
      const go = () => { if (!running) { running = true; requestAnimationFrame(loop); } };
      const at = (x, y) => { if (x && x.getBoundingClientRect) { const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2 + scrollY]; } return [x, y]; };
      const COLORS = ["#ffd77a", "#ff8fa3", "#7aa2ff", "#c08bff", "#6be0c8"];
      return {
        burst(x, y, o = {}) { ensure(); const [px, py] = at(x, y), n = o.count || 24; for (let i = 0; i < n; i++) { const a = Math.random() * 7, v = (o.speed || 4) * (0.4 + Math.random()); parts.push({ x: px, y: py, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: 0.06, r: 2 + Math.random() * 3, c: o.color || COLORS[i % COLORS.length], life: 0.9, max: 0.9, rot: 0, vr: 0 }); } go(); },
        confetti(o = {}) { ensure(); const w = innerWidth; for (let i = 0; i < (o.count || 90); i++) parts.push({ x: Math.random() * w, y: -10 - Math.random() * 60 + scrollY, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3, g: 0.05, r: 3 + Math.random() * 3, sq: 1, c: COLORS[i % COLORS.length], life: 2.6, max: 2.6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3 }); go(); },
        shake(el, px = 8) { el?.animate?.([0, 1, 2, 3, 4, 5].map((k) => ({ transform: `translate(${k === 5 ? 0 : (Math.random() - 0.5) * px * 2}px,${k === 5 ? 0 : (Math.random() - 0.5) * px}px)` })), { duration: 380, easing: "ease-out" }); },
        flash(color = "#fff") { const f = document.createElement("div"); f.className = "k-flash"; f.style.background = color; document.body.append(f); setTimeout(() => f.remove(), 450); },
      };
    })(),
    /** animate a number: await kit.tween(0, 100, 400, (v) => …, "out") — eases: linear|in|out|inout|back|spring */
    tween(from, to, ms, fn, ease = "out") {
      const E = { linear: (t) => t, in: (t) => t * t * t, out: (t) => 1 - (1 - t) ** 3, inout: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2), back: (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2, spring: (t) => 1 - Math.cos(t * 4.5 * Math.PI) * Math.exp(-t * 6) };
      return new Promise((done) => { const t0 = performance.now(), f = E[ease] || E.out; const step = (now) => { const t = Math.min(1, (now - t0) / ms); fn(from + (to - from) * f(t)); t < 1 ? requestAnimationFrame(step) : done(); }; requestAnimationFrame(step); });
    },
    /** big announcement that pops in and out over the view: kit.banner("Round 2", {sub:"Prize 6", tone:"win"|"lose"|"info"}) */
    banner(text, o = {}) { const b = document.createElement("div"); b.className = "k-banner " + (o.tone || "info"); b.innerHTML = `<b>${esc(text)}</b>${o.sub ? `<span>${esc(o.sub)}</span>` : ""}`; document.body.append(b); if (o.sound !== false) kit.sfx(o.tone === "win" ? "win" : o.tone === "lose" ? "lose" : "start"); setTimeout(() => b.remove(), o.ms || 1500); return b; },
    /** game art. kit.art.card(value, {back, label, accent, size}) → element with .reveal(v) / .hide(); kit.art.chip(text, tone) */
    art: {
      card(value, o = {}) {
        const c = document.createElement("div"); c.className = "k-card3" + (o.back ? " back" : "") + (o.accent ? " accent" : ""); if (o.size) c.style.setProperty("--cw", o.size + "px");
        const paint = (v) => { c.innerHTML = `<div class="k-c-face"><i class="tl">${v ?? ""}</i><b>${v ?? ""}</b><i class="br">${v ?? ""}</i>${o.label ? `<em>${esc(o.label)}</em>` : ""}</div><div class="k-c-back"></div>`; };
        paint(value);
        c.reveal = (v) => { paint(v); c.classList.remove("back"); c.classList.add("flipping"); kit.sfx("flip"); setTimeout(() => c.classList.remove("flipping"), 520); };
        c.hide = () => c.classList.add("back"); c.set = (v) => paint(v);
        return c;
      },
      chip(text, tone = "") { const c = document.createElement("span"); c.className = "k-chip2 " + tone; c.textContent = text; return c; },
    },
    /** consistent game button: kit.button("Start", fn, {tone:"primary"|"ghost"}) */
    button(label, fn, o = {}) { const b = document.createElement("button"); b.className = "k-btn " + (o.tone || "primary"); b.innerHTML = label; b.onclick = (e) => { kit.sfx("tap"); fn?.(e); }; return b; },
    /** eyes-free remote: one big gesture surface. kit.remote({onSwipe(dir:"up"|"down"|"left"|"right"), onTap(), onDouble(), onHold(), label, status})
     *  Works without looking: the whole surface listens, every gesture buzzes, arrow keys / space / enter work on a laptop. Returns {el, status(text)}. */
    remote(o = {}) {
      const el = add(`<div class="k-remote" tabindex="0"><div class="k-rm-status">${esc(o.status || "")}</div><div class="k-rm-hint">${esc(o.label || "Swipe to move · tap · hold")}</div><div class="k-rm-glyph">◎</div></div>`);
      if (o.body) { const slot = document.createElement("div"); slot.className = "k-rm-body"; slot.append(o.body); el.append(slot); el.classList.add("has-body"); }
      const buzz = (p) => { try { navigator.vibrate?.(p); } catch {} };
      const glyph = el.querySelector(".k-rm-glyph"), show = (t, cls) => { glyph.textContent = t; glyph.className = "k-rm-glyph " + cls; void glyph.offsetWidth; glyph.classList.add("go"); };
      const fire = (kind, dir) => {
        if (kind === "swipe") { buzz(12); kit.sfx("tick"); show({ up: "↑", down: "↓", left: "←", right: "→" }[dir], "sw-" + dir); o.onSwipe?.(dir); }
        else if (kind === "tap") { buzz(20); kit.sfx("tap"); show("•", "tap"); o.onTap?.(); }
        else if (kind === "double") { buzz([20, 40, 20]); show("••", "tap"); o.onDouble?.(); }
        else if (kind === "hold") { buzz([40, 30, 40]); show("◉", "hold"); o.onHold?.(); }
      };
      let st = null, lastTap = 0, tapTimer = 0, holdTimer = 0;
      el.addEventListener("pointerdown", (e) => {
        el.setPointerCapture?.(e.pointerId); st = { x: e.clientX, y: e.clientY, t: performance.now(), held: false };
        const r = el.getBoundingClientRect(), ring = document.createElement("i"); ring.className = "k-rm-ring"; ring.style.left = e.clientX - r.left + "px"; ring.style.top = e.clientY - r.top + "px"; el.append(ring); setTimeout(() => ring.remove(), 600);
        clearTimeout(holdTimer); holdTimer = setTimeout(() => { if (st && Math.hypot(st.dx || 0, st.dy || 0) < 18 && !(st.turned > 6)) { st.held = true; fire("hold"); } }, 480);
      });
      const body = el.querySelector(".k-rm-body");
      el.addEventListener("pointermove", (e) => {
        if (!st) return; st.dx = e.clientX - st.x; st.dy = e.clientY - st.y;
        (st.trail ||= []).push([e.clientX, e.clientY, performance.now()]); if (st.trail.length > 6) st.trail.shift();
        if (o.drag && body) { body.style.transition = "none"; body.style.transform = `translate(${st.dx * 0.9}px,${st.dy * 0.9}px) rotate(${st.dx * 0.06}deg)`; }
        if (o.onRotate) { // circular drag around the centre → degrees turned (clockwise positive)
          const r = el.getBoundingClientRect(), a = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI;
          if (st.ang != null) { let d = a - st.ang; if (d > 180) d -= 360; if (d < -180) d += 360; if (Math.abs(d) < 90) { o.onRotate(d); st.turned = (st.turned || 0) + Math.abs(d); } }
          st.ang = a;
        }
      });
      el.addEventListener("pointerup", (e) => {
        clearTimeout(holdTimer); if (!st || st.held || (o.onRotate && (st.turned || 0) > 12)) { st = null; return; }
        const dx = e.clientX - st.x, dy = e.clientY - st.y, d = Math.hypot(dx, dy), tr = st.trail || [], a = tr[0], b = tr[tr.length - 1];
        const vy = a && b && b[2] > a[2] ? (b[1] - a[1]) / (b[2] - a[2]) : 0; st = null; // px per ms (negative = upward)
        if (o.drag && body) {
          if (o.onFling && (vy < -0.6 || dy < -110)) { body.style.transition = "transform .32s cubic-bezier(.4,0,1,1),opacity .32s"; body.style.transform = `translate(${dx}px,-${el.clientHeight}px) rotate(${dx * 0.08}deg) scale(.7)`; body.style.opacity = "0"; kit.sfx("swoosh"); buzz([15, 25, 40]); setTimeout(() => { body.style.transition = "none"; body.style.transform = ""; body.style.opacity = ""; o.onFling("up"); }, 320); return; }
          body.style.transition = "transform .45s cubic-bezier(.22,1.5,.36,1)"; body.style.transform = "";
        }
        if (d > 28) return fire("swipe", Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up");
        const now = performance.now();
        if (o.onDouble && now - lastTap < 300) { clearTimeout(tapTimer); lastTap = 0; return fire("double"); }
        lastTap = now; if (o.onDouble) tapTimer = setTimeout(() => fire("tap"), 300); else fire("tap");
      });
      el.addEventListener("pointercancel", () => { clearTimeout(holdTimer); st = null; });
      el.addEventListener("keydown", (e) => { const k = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" }[e.key]; if (k) { e.preventDefault(); fire("swipe", k); } else if (e.key === " ") { e.preventDefault(); fire("tap"); } else if (e.key === "Enter") { e.preventDefault(); fire(o.onDouble ? "double" : "hold"); } });
      return { el, status: (t) => { el.querySelector(".k-rm-status").textContent = t; } };
    },
    /** two-thumb gamepad: left half = analogue stick (drag), right side = buttons. Multi-touch, works blind.
     *  kit.pad({buttons:[{id:"a",label:"Jump"}], status, onChange(state)}) → {el, status(t)}; state = {x:-1..1, y:-1..1, a:bool, …, presses:{a:n}} */
    pad(o = {}) {
      const btns = o.buttons || [{ id: "a", label: "A" }];
      const el = add(`<div class="k-pad"><div class="k-pad-status">${esc(o.status || "")}</div><div class="k-pad-l"><div class="k-pad-ring"><i></i></div><span>drag</span></div><div class="k-pad-r">${btns.map((b) => `<button data-b="${esc(b.id)}" class="k-pad-btn">${esc(b.label)}</button>`).join("")}</div></div>`);
      const st = { x: 0, y: 0, presses: {} }; btns.forEach((b) => { st[b.id] = false; st.presses[b.id] = 0; });
      const ring = el.querySelector(".k-pad-ring"), knob = ring.querySelector("i"), L = el.querySelector(".k-pad-l");
      const emit = () => o.onChange?.({ ...st, presses: { ...st.presses } });
      let stickId = null, cx = 0, cy = 0;
      const R = () => ring.getBoundingClientRect().width / 2 || 50;
      L.addEventListener("pointerdown", (e) => { e.preventDefault(); stickId = e.pointerId; L.setPointerCapture(e.pointerId); const r = L.getBoundingClientRect(); cx = e.clientX; cy = e.clientY; ring.style.left = cx - r.left + "px"; ring.style.top = cy - r.top + "px"; ring.classList.add("on"); kit.sfx("tick"); });
      L.addEventListener("pointermove", (e) => { if (e.pointerId !== stickId) return; const max = R(), dx = e.clientX - cx, dy = e.clientY - cy, d = Math.min(max, Math.hypot(dx, dy)), a = Math.atan2(dy, dx); knob.style.transform = `translate(${Math.cos(a) * d}px,${Math.sin(a) * d}px)`; const nx = Math.round((Math.cos(a) * d / max) * 100) / 100, ny = Math.round((Math.sin(a) * d / max) * 100) / 100, x = Math.abs(nx) < 0.18 ? 0 : nx, y = Math.abs(ny) < 0.18 ? 0 : ny; if (Math.sign(x) !== Math.sign(st.x)) navigator.vibrate?.(8); if (Math.abs(x - st.x) > 0.04 || Math.abs(y - st.y) > 0.04 || Math.sign(x) !== Math.sign(st.x)) { st.x = x; st.y = y; emit(); } });
      const up = (e) => { if (e.pointerId !== stickId) return; stickId = null; knob.style.transform = ""; ring.classList.remove("on"); if (st.x || st.y) { st.x = 0; st.y = 0; emit(); } };
      L.addEventListener("pointerup", up); L.addEventListener("pointercancel", up);
      el.querySelectorAll(".k-pad-btn").forEach((b) => {
        const id = b.dataset.b;
        b.addEventListener("pointerdown", (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add("on"); st[id] = true; st.presses[id]++; navigator.vibrate?.(12); kit.sfx("tap"); emit(); });
        const rel = () => { if (!st[id]) return; b.classList.remove("on"); st[id] = false; emit(); };
        b.addEventListener("pointerup", rel); b.addEventListener("pointercancel", rel);
      });
      addEventListener("keydown", (e) => { if (e.repeat) return; const k = { ArrowLeft: -1, ArrowRight: 1, a: -1, d: 1 }[e.key]; if (k) { st.x = k; emit(); } else if (e.key === " " || e.key === "ArrowUp" || e.key === "w") { const id = btns[0].id; if (!st[id]) { st[id] = true; st.presses[id]++; emit(); } } });
      addEventListener("keyup", (e) => { const k = { ArrowLeft: -1, ArrowRight: 1, a: -1, d: 1 }[e.key]; if (k && st.x === k) { st.x = 0; emit(); } else if (e.key === " " || e.key === "ArrowUp" || e.key === "w") { const id = btns[0].id; st[id] = false; emit(); } });
      return { el, status: (t) => { el.querySelector(".k-pad-status").textContent = t; } };
    },
    /** multi-screen lobby: who is here, which screen plays which role, one Start button.
     *  kit.lobby({blurb, roles:[{id, icon, label, prefer:"laptop"|"phone"}], mine:"roleId", devices, onPick(id), onStart()}) */
    lobby(o) {
      // members: from room.members. Each role card shows the real device in it: active / open but away / not here.
      const ms = o.members || [], icon = (k) => (k === "phone" ? "📱" : k === "tablet" ? "📲" : "💻");
      const card = (r) => {
        const m = ms.find((x) => x.role === r.id && x.active) || ms.find((x) => x.role === r.id && x.away) || ms.find((x) => x.role === r.id);
        const st = !m ? ["missing", `open this on your ${r.prefer || "other device"}`] : m.active ? ["active", m.me ? "this screen" : `${icon(m.kind)} ${m.kind} · active`] : m.away ? ["away", `${icon(m.kind)} ${m.kind} · open but not on this message`] : ["missing", "lost connection"];
        return `<button class="k-lb-role ${st[0]} ${r.id === o.mine ? "mine" : ""}" data-r="${esc(r.id)}"><b>${r.icon}</b><span>${esc(r.label)}</span><em><i class="k-lb-dot"></i>${esc(st[1])}</em></button>`;
      };
      const ready = o.roles.every((r) => ms.some((m) => m.role === r.id && m.active));
      const box = add(`<div class="k-lobby">${o.blurb ? `<p>${o.blurb}</p>` : ""}<div class="k-lb-roles">${o.roles.map(card).join("")}</div>${o.difficulties ? `<div class="k-seg">${o.difficulties.map((d) => `<button data-d="${esc(d.id)}" class="${d.id === o.difficulty ? "on" : ""}"><b>${esc(d.label)}</b>${d.sub ? `<span>${esc(d.sub)}</span>` : ""}</button>`).join("")}</div>` : ""}<button class="k-lb-go" ${ready || o.allowSolo ? "" : "disabled"}>${ready ? "Start" : "Waiting for every screen…"}</button><div class="k-lb-foot"><span class="k-lb-tip">Tap a card to put this screen in that role.</span><button class="k-lb-snd">⚙ Sound</button></div></div>`);
      box.querySelectorAll(".k-seg button").forEach((b) => (b.onclick = () => { kit.sfx("tap"); o.onDifficulty?.(b.dataset.d); }));
      box.querySelector(".k-lb-snd").onclick = () => kit.settings();
      box.querySelectorAll(".k-lb-role").forEach((b) => (b.onclick = () => o.onPick?.(b.dataset.r)));
      box.querySelector(".k-lb-go").onclick = () => o.onStart?.();
      return box;
    },
    /** device sound settings sheet (volume, mute, test), saved on the laptop: kit.settings() */
    settings() {
      kit.sfx.unlock?.();
      document.querySelector(".k-set")?.remove();
      const w = document.createElement("div"); w.className = "k-set";
      w.innerHTML = `<div class="k-set-card"><div class="k-set-h"><b>Sound on this ${esc(kit.device.name.toLowerCase())}</b><button class="k-set-x">✕</button></div>
        <label class="k-set-row"><span>Volume</span><input type="range" min="0" max="100" value="${Math.round(kit.sfx.volume * 100)}"></label>
        <label class="k-set-row"><span>Mute</span><input type="checkbox" ${kit.sfx.muted ? "checked" : ""}></label>
        <div class="k-set-test">${["clunk", "coin", "flip", "win", "alarm"].map((n) => `<button data-n="${n}">${n}</button>`).join("")}</div>
        <p class="k-set-tip">Effects mix with your music. Device silent mode may mute them.</p></div>`;
      const save = () => kit.store("kit-prefs").set("sound", { volume: kit.sfx.volume, muted: kit.sfx.muted }).catch(() => {});
      w.querySelector("input[type=range]").oninput = (e) => { kit.sfx.setVolume(e.target.value / 100); };
      w.querySelector("input[type=range]").onchange = () => { kit.sfx("coin"); save(); };
      w.querySelector("input[type=checkbox]").onchange = (e) => { kit.sfx.muted = e.target.checked; save(); };
      w.querySelectorAll(".k-set-test button").forEach((b) => (b.onclick = () => kit.sfx(b.dataset.n)));
      w.onclick = (e) => { if (e.target === w || e.target.closest(".k-set-x")) w.remove(); };
      document.body.append(w); return w;
    },
    /** a character speaking in a game: kit.say(container, "I heard that.", {who:"Claude", face:"🤖", mood:"warn"|"calm"|"gloat"}) — replaces its last line, types out */
    say(container, text, o = {}) {
      let b = container.querySelector(":scope > .k-say");
      if (!b) { b = document.createElement("div"); b.className = "k-say"; b.innerHTML = `<span class="k-say-face"></span><div><em></em><p></p></div>`; container.append(b); }
      b.dataset.mood = o.mood || "calm"; b.querySelector(".k-say-face").textContent = o.face || "🤖"; b.querySelector("em").textContent = o.who || "Claude";
      const p = b.querySelector("p"); clearInterval(b._t); p.textContent = ""; let i = 0;
      b.animate([{ transform: "translateY(-6px)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 260, easing: "cubic-bezier(.22,1.3,.36,1)" });
      b._t = setInterval(() => { p.textContent = text.slice(0, ++i); if (i % 3 === 0) kit.sfx("tick"); if (i >= text.length) clearInterval(b._t); }, 22);
      return b;
    },
    /** pause veil for multi-screen play: kit.paused(el, "Phone left: paused") shows/hides an overlay inside el */
    paused(el, text) { let v = el.querySelector(":scope > .k-veil"); if (!text) { v?.remove(); return; } if (!v) { v = document.createElement("div"); v.className = "k-veil"; el.style.position ||= "relative"; el.append(v); } v.innerHTML = `<b>⏸</b><span>${esc(text)}</span>`; },
    device: window.__VIEW_DEVICE || { id: "unknown", kind: "laptop", name: "Device" },
    /** is this view on screen right now (chat scrolled to it, tab visible) */
    visible: true,
    /** devices active in this chat right now: await kit.devices() → [{id, kind, name, visible, ageSec}] */
    devices() { return roomCall({ op: "devices" }).then((d) => d.devices || []); },
    /** live state shared by every device showing this view: const r = kit.room("game"); await r.get(); r.set({...}); r.on(s => …) */
    room(ns) {
      let v = 0, members = [], role = null, beat = 0; const fns = new Set(), mfns = new Set();
      const ACTIVE_MS = 9000;
      addEventListener("message", (e) => {
        if (e.data?.ctVisible != null) { kit.visible = e.data.ctVisible; if (role !== null) ping(); return; }
        if (e.data?.ctRoomEvent !== ns) return; const d = e.data.data;
        if (d.type === "members") { members = d.members || []; mfns.forEach((fn) => fn(api.members)); return; }
        if (d.v < v) return; v = d.v; fns.forEach((fn) => fn(d.state, d));
      });
      const ping = (leave) => roomCall({ op: "presence", ns, role, leave }).then((d) => { if (d?.members) { members = d.members; mfns.forEach((fn) => fn(api.members)); } }).catch(() => {});
      const api = {
        get: async () => { const d = await roomCall({ op: "get", ns }); v = d.v; return d.state; },
        set: async (state, o = {}) => { try { const d = await roomCall({ op: "set", ns, state, v: o.v, reset: o.reset }); v = d.v; return d.state; } catch (e) { if (e.status === 409) { v = e.data.v; throw Object.assign(new Error("stale"), { state: e.data.state }); } throw e; } },
        on: (fn) => { if (!fns.size && !mfns.size) roomCall({ op: "watch", ns }).catch(() => {}); fns.add(fn); return () => fns.delete(fn); },
        get v() { return v; },
        /** say "this device is in the game" (heartbeat every 3 s, with whether the view is on screen). Call again to change role. */
        join(r = "") { role = r; ping(); clearInterval(beat); beat = setInterval(ping, 3000); addEventListener("pagehide", () => ping(true)); },
        leave() { clearInterval(beat); ping(true); role = null; },
        /** devices in this game: [{id, kind, role, name, here, active, away, me}] — active = heartbeat fresh AND on screen */
        get members() { return members.map((m) => { const fresh = m.ageMs < ACTIVE_MS; return { ...m, me: m.id === kit.device.id, here: fresh, active: fresh && m.visible, away: fresh && !m.visible }; }); },
        onMembers(fn) { if (!fns.size && !mfns.size) roomCall({ op: "watch", ns }).catch(() => {}); mfns.add(fn); return () => mfns.delete(fn); },
        /** true when every listed role has an active device: room.ready(["planet","shields"]) */
        ready(roles) { const ms = api.members; return roles.every((r) => ms.some((m) => m.role === r && m.active)); },
      };
      return api;
    },
    store(ns) {
      const call = (op, key, value) => new Promise((ok, fail) => {
        const req = Math.random().toString(36).slice(2);
        const on = (e) => { if (e.data?.ctStore !== req) return; removeEventListener("message", on); clearTimeout(t); e.data.error ? fail(new Error(e.data.error)) : ok(e.data.data); };
        const t = setTimeout(() => { removeEventListener("message", on); fail(new Error("No answer from the laptop")); }, 8000);
        addEventListener("message", on); parent.postMessage({ ctView: ID, store: { req, op, ns, key, value } }, "*");
      });
      return { get: () => call("get"), set: (k, v) => call("set", k, v), append: (k, v) => call("append", k, v), remove: (k) => call("delete", k) };
    },
    // kit.music({ tab: "play" | "upload", q }): the laptop's Navidrome library in the chat — shelves, search, album pages, a mini player that
    // expands into Now Playing, and an Upload tab. Sealed view: every read, song, cover and upload goes through the page (music paths only).
    music(opts = {}) {
      const call = (msg, tr) => new Promise((ok, fail) => {
        const req = Math.random().toString(36).slice(2);
        const on = (e) => { if (e.data?.ctMusic !== req) return; removeEventListener("message", on); clearTimeout(t); e.data.error ? fail(new Error(e.data.error)) : ok(e.data); };
        const t = setTimeout(() => { removeEventListener("message", on); fail(new Error("No answer from the laptop")); }, msg.op === "get" ? 15000 : 180000);
        addEventListener("message", on); parent.postMessage({ ctView: ID, music: { req, ...msg } }, "*", tr || []);
      });
      // Titles from files often repeat the artist ("Witt Lowry - Move On (Prod. By Dan Haynes)"): drop the artist, move the producer credit out.
      const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tidy = (x) => { if (!x || typeof x.title !== "string") return x; let t = x.title.trim(), credit = "";
        if (x.artist) t = t.replace(new RegExp(`^${reEsc(x.artist.trim())}\\s*[-–—:|]\\s*`, "i"), "");
        t = t.replace(/\s*[([]\s*prod(?:uced)?\.?\s*(?:by)?\s*([^)\]]+)[)\]]\s*/i, (_, who) => { credit = who.trim(); return " "; }).trim();
        return { ...x, title: t || x.title, credit, album: /^\[unknown/i.test(x.album || "") ? "" : x.album }; };
      const get = (path) => call({ op: "get", path }).then((r) => { const d = r.data; if (d && Array.isArray(d.songList)) d.songList = d.songList.map(tidy); if (d && Array.isArray(d.songs)) d.songs = d.songs.map(tidy); if (d && /^\[unknown/i.test(d.name || "")) d.name = d.artist ? `${d.artist} · songs` : "Songs"; if (d && Array.isArray(d.albums)) d.albums.forEach((a) => { if (/^\[unknown/i.test(a.name || "")) a.name = a.artist ? `${a.artist} · songs` : "Songs"; }); return d; });
      const blobUrl = (path) => call({ op: "bytes", path }).then((r) => URL.createObjectURL(new Blob([r.data], { type: r.type || "" })));
      const I = { // 24px icons
        play: '<path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/>',
        pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2"/><rect x="13.5" y="5" width="4" height="14" rx="1.2"/>',
        next: '<path d="M5 6.2v11.6a.8.8 0 0 0 1.25.66L14 13v4.6a1 1 0 0 0 2 0V6.4a1 1 0 0 0-2 0V11L6.25 5.54A.8.8 0 0 0 5 6.2z" transform="translate(2 0)"/>',
        prev: '<path d="M19 6.2v11.6a.8.8 0 0 1-1.25.66L10 13v4.6a1 1 0 0 1-2 0V6.4a1 1 0 0 1 2 0V11l7.75-5.46A.8.8 0 0 1 19 6.2z" transform="translate(-2 0)"/>',
        shuffle: '<path d="M16 4h4v4M20 4l-6.5 6.5M4 20l6-6M16 20h4v-4M20 20 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
        star: '<path d="m12 3.5 2.6 5.3 5.9.86-4.25 4.14 1 5.86L12 16.9l-5.25 2.76 1-5.86L3.5 9.66l5.9-.86z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
        starOn: '<path d="m12 3.5 2.6 5.3 5.9.86-4.25 4.14 1 5.86L12 16.9l-5.25 2.76 1-5.86L3.5 9.66l5.9-.86z"/>',
        back: '<path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
        down: '<path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
        search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
        note: '<path d="M9 18.5a2.5 2.5 0 1 1-2.5-2.5c.9 0 1.7.3 2.5.9V5.6l11-2.1v12.9a2.5 2.5 0 1 1-2.5-2.5c.9 0 1.7.3 2.5.9V7.3L11 9v9.5z" transform="translate(-1 1)"/>',
        list: '<path d="M4 7h11M4 12h11M4 17h7M18 14v6m-3-3h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
        up: '<path d="m6 15 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
        check: '<path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
      };
      const ico = (n, s = 22) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="currentColor" aria-hidden="true">${I[n]}</svg>`;
      if (!document.getElementById("k-mu-css")) document.head.insertAdjacentHTML("beforeend", `<style id="k-mu-css">
        .k-mu{display:flex;flex-direction:column;gap:10px;--mu-r:14px;min-width:0;height:var(--mu-h,560px)}.k-mu>*{min-width:0;flex:none}.k-mu-body,.k-mu-upl{flex:1 1 0!important;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content;align-content:start;gap:12px;scrollbar-width:none;border-radius:var(--r-md,14px)}.k-mu-body::-webkit-scrollbar,.k-mu-upl::-webkit-scrollbar{display:none}.k-mu.compact{height:auto}.k-mu-nudge{position:relative;background:var(--text)!important;color:var(--canvas,#000)!important}.k-mu-nudge::after{content:"";position:absolute;inset:-4px;border-radius:50%;border:2px solid var(--text);animation:k-mu-ping 1.4s ease-out infinite}@keyframes k-mu-ping{0%{opacity:.8;transform:scale(.9)}100%{opacity:0;transform:scale(1.35)}}.k-mu.compact>:not(.k-mu-mini){display:none!important}.k-mu.compact .k-mu-mini{display:grid!important;background:var(--tile)!important;animation:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}.k-mu-note{display:grid!important;place-items:center;aspect-ratio:1;background:linear-gradient(135deg,color-mix(in srgb,var(--text) 18%,var(--tile)),var(--tile))!important;color:var(--text);animation:none!important}.k-mu-mini.idle{grid-template-columns:48px minmax(0,1fr) auto auto auto}.k-mu-body:has(.k-mu-alb-wrap){display:flex;flex-direction:column;overflow:hidden}.k-mu-alb-wrap{flex:1;display:flex;flex-direction:column;gap:10px;min-height:0}.k-mu-alb-wrap .k-mu-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}.k-mu [hidden]{display:none!important}
        .k-mu :where(button){font:inherit;color:inherit;border:0;background:none;padding:0;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
        .k-mu-top{display:flex;gap:8px;align-items:center}
        .k-mu-seg{display:flex;padding:3px;border-radius:var(--r-pill,999px);background:var(--soft);flex:none}
        .k-mu-seg button{padding:7px 14px;border-radius:var(--r-pill,999px);font:650 13px system-ui;color:var(--muted)}.k-mu-seg button.on{background:var(--tile);color:var(--text);box-shadow:0 1px 4px #0004}
        .k-mu-find{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:0 12px;height:38px;border-radius:var(--r-pill,999px);background:var(--soft);color:var(--muted)}
        .k-mu-find input{flex:1;min-width:0;border:0;background:none;color:var(--text);font:15px system-ui;outline:none;height:100%}
        .k-mu-find:focus-within{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--text) 28%,transparent)}
        .k-mu-h{display:flex;align-items:baseline;justify-content:space-between;margin:6px 2px -2px;font:700 16px system-ui;letter-spacing:-.01em}.k-mu-h small{font:500 12px system-ui;color:var(--muted)}
        .k-mu-shelf{display:grid;grid-auto-flow:column;grid-auto-columns:132px;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding:2px 2px 6px;scrollbar-width:none;touch-action:pan-x pan-y}
        .k-mu-shelf::-webkit-scrollbar{display:none}
        .k-mu-card{scroll-snap-align:start;text-align:left;min-width:0;display:grid;gap:6px}
        .k-mu-cov{position:relative;display:block;aspect-ratio:1;border-radius:var(--mu-r);background:var(--soft) center/cover no-repeat;box-shadow:0 6px 18px -8px #000a;overflow:hidden}
        .k-mu-cov:empty::after{content:"";position:absolute;inset:0;background:linear-gradient(110deg,transparent 30%,color-mix(in srgb,var(--text) 7%,transparent) 50%,transparent 70%);background-size:220% 100%;animation:k-mu-sh 1.3s linear infinite}
        .k-mu-cov.ok::after{display:none}
        @keyframes k-mu-sh{to{background-position:-220% 0}}
        .k-mu-card b,.k-mu-card small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-card b{font:600 13.5px system-ui}.k-mu-card small{font:12.5px system-ui;color:var(--muted);margin-top:-4px}
        .k-mu-play-on{position:absolute;right:8px;bottom:8px;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--text);color:var(--canvas,#000);box-shadow:0 4px 12px #0007;opacity:0;transform:translateY(6px);transition:.2s}
        .k-mu-card:hover .k-mu-play-on,.k-mu-card:focus-visible .k-mu-play-on{opacity:1;transform:none}
        .k-mu-list{display:grid;gap:2px}
        .k-mu-row{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:12px;align-items:center;width:100%;text-align:left;padding:6px;border-radius:var(--r-md,14px)}
        .k-mu-row:active{background:var(--soft)}@media(hover:hover){.k-mu-row:hover{background:var(--soft)}}
        .k-mu-row .k-mu-cov{width:44px;border-radius:var(--r-sm,10px);box-shadow:none}
        .k-mu-row .n{width:44px;text-align:center;color:var(--muted);font:600 13px system-ui;font-variant-numeric:tabular-nums}
        .k-mu-row span{min-width:0}.k-mu-row b,.k-mu-row small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-row b{font:550 14.5px system-ui}.k-mu-row small{font:12.5px system-ui;color:var(--muted)}
        .k-mu-row time{color:var(--muted);font:12.5px system-ui;font-variant-numeric:tabular-nums}
        .k-mu-row.on b{color:var(--aur1)}
        .k-mu-eq{display:inline-flex;gap:2px;align-items:flex-end;height:14px}.k-mu-eq i{width:3px;background:var(--aur1);border-radius:1px;animation:k-mu-eq .9s ease-in-out infinite alternate}
        .k-mu-eq i:nth-child(2){animation-delay:-.3s}.k-mu-eq i:nth-child(3){animation-delay:-.6s}.k-mu-eq.paused i{animation-play-state:paused}
        @keyframes k-mu-eq{0%{height:3px}100%{height:14px}}
        .k-mu-alb{display:grid;grid-template-columns:128px minmax(0,1fr);gap:14px;align-items:end}
        .k-mu-alb .k-mu-cov{border-radius:var(--r-md,14px)}
        .k-mu-alb h2{margin:0;font:750 20px/1.15 system-ui;letter-spacing:-.02em;overflow-wrap:anywhere}.k-mu-alb p{margin:4px 0 10px;color:var(--muted);font:13px system-ui}
        .k-mu-acts{display:flex;gap:8px}
        .k-mu-btn{display:inline-flex;align-items:center;gap:6px;height:38px;padding:0 16px;border-radius:var(--r-pill,999px);font:650 14px system-ui!important;background:var(--soft)}
        .k-mu-btn.pri{background:var(--text);color:var(--canvas,#000)!important}
        .k-mu-back{display:inline-flex;align-items:center;gap:2px;color:var(--muted);font:600 13px system-ui!important;margin:-2px 0 -4px -4px;height:30px}
        .k-mu-empty{display:grid;place-items:center;gap:8px;text-align:center;padding:26px 12px;color:var(--muted);font:14px system-ui}.k-mu-empty b{color:var(--text);font:650 16px system-ui}
        .k-mu-mini{position:relative;z-index:3;display:grid;grid-template-columns:46px minmax(0,1fr) auto auto auto;gap:10px;align-items:center;padding:8px 8px 10px;border-radius:var(--r-md,14px);overflow:hidden;
          background:color-mix(in srgb,var(--tile) 88%,transparent);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);box-shadow:0 10px 30px -10px #000c,inset 0 0 0 1px color-mix(in srgb,var(--text) 7%,transparent);cursor:pointer}
        .k-mu-mini .k-mu-cov{width:46px;border-radius:var(--r-sm,10px);box-shadow:none}
        .k-mu-mini b,.k-mu-mini small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-mini b{font:600 14px system-ui}.k-mu-mini small{font:12.5px system-ui;color:var(--muted)}
        .k-mu-ib{width:40px;height:40px;border-radius:50%;display:grid;place-items:center}.k-mu-ib:active{background:var(--soft)}
        .k-mu-line{position:absolute;left:0;right:0;bottom:0;height:3px;background:color-mix(in srgb,var(--text) 10%,transparent)}.k-mu-line i{display:block;height:100%;width:0;background:var(--text);border-radius:0 2px 2px 0}
        .k-mu-np{position:relative;flex:1 1 0!important;min-height:0;display:flex;flex-direction:column;border-radius:var(--r-xl,24px);overflow:hidden;isolation:isolate;background:var(--tile)}
        .k-mu-np.rise{animation:k-mu-rise .42s cubic-bezier(.2,.9,.25,1)}@keyframes k-mu-rise{from{opacity:0;transform:translateY(18px) scale(.97)}}
        .k-mu-np::before{content:"";position:absolute;inset:-60px;z-index:-1;background:var(--np-art,none) center/cover;filter:blur(46px) saturate(1.7) brightness(.5);opacity:.95;transition:background-image .6s;animation:k-mu-drift 24s ease-in-out infinite alternate}
        @keyframes k-mu-drift{to{transform:scale(1.15) rotate(6deg)}}
        .k-mu-np::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(to bottom,transparent 40%,color-mix(in srgb,var(--tile) 55%,transparent));opacity:0;transition:opacity .35s}.k-mu-np.deep::after{opacity:1}
        .k-mu-np .hd{flex:none;display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px 0;color:color-mix(in srgb,var(--text) 80%,transparent);font:650 12px system-ui;letter-spacing:.06em;text-transform:uppercase}
        .k-mu-np .hd .al{flex:1;min-width:0;text-align:center;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
        .k-mu-sc{flex:1 1 0;min-height:0;overflow-y:auto;overscroll-behavior:contain;scroll-snap-type:y proximity;scrollbar-width:none}.k-mu-sc::-webkit-scrollbar{display:none}
        .k-mu-npm{height:100%;min-height:330px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:12px;padding:6px 18px 6px;scroll-snap-align:start}.k-mu-npm>*{flex:none}
        .k-mu-art{position:relative;flex:1 1 0!important;min-height:60px;width:100%;display:grid;place-items:center}
        .k-mu-art .k-mu-cov{grid-area:1/1;height:100%;max-height:320px;width:auto;max-width:100%;aspect-ratio:1;border-radius:var(--r-lg,20px);box-shadow:0 24px 50px -18px #000;transition:transform .5s cubic-bezier(.3,1.4,.5,1),opacity .35s}
        .k-mu-np.paused .k-mu-art .k-mu-cov{transform:scale(.88)}
        .k-mu-art .k-mu-cov.in{animation:k-mu-in .45s cubic-bezier(.2,.9,.25,1)}.k-mu-art .k-mu-cov.out{opacity:0;transform:scale(.92) translateX(-14px)}
        @keyframes k-mu-in{from{opacity:0;transform:scale(.9) translateX(16px)}}
        .k-mu-np .t{width:100%;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px}
        .k-mu-np .t b,.k-mu-np .t small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-np .t b{font:750 20px system-ui;letter-spacing:-.015em}.k-mu-np .t small{font:15px system-ui;color:color-mix(in srgb,var(--text) 70%,transparent)}
        .k-mu-seek{width:100%}.k-mu-seek input{width:100%;margin:0;height:22px;accent-color:var(--text);cursor:pointer}
        .k-mu-seek div{display:flex;justify-content:space-between;font:12px system-ui;color:color-mix(in srgb,var(--text) 65%,transparent);font-variant-numeric:tabular-nums;margin-top:-2px}
        .k-mu-ctl{width:100%;display:flex;justify-content:space-between;align-items:center}
        .k-mu-big{width:66px;height:66px;border-radius:50%;display:grid;place-items:center;background:var(--text);color:var(--canvas,#000)!important;box-shadow:0 10px 26px -8px #000b;transition:transform .15s}.k-mu-big:active{transform:scale(.92)}
        .k-mu-ctl .k-mu-ib{width:48px;height:48px;transition:transform .15s}.k-mu-ctl .k-mu-ib:active{transform:scale(.85)}.k-mu-ib.on{color:var(--aur1)}
        .k-mu-pull{display:flex;flex-direction:column;align-items:center;gap:0;padding:2px 14px 0;color:color-mix(in srgb,var(--text) 60%,transparent);font:650 11px system-ui!important;letter-spacing:.06em;text-transform:uppercase}
        .k-mu-pull i{display:block;animation:k-mu-nudge-up 1.8s ease-in-out infinite}@keyframes k-mu-nudge-up{0%,60%,100%{transform:none}30%{transform:translateY(-4px)}}
        .k-mu-q{padding:6px 12px 16px;scroll-snap-align:start;display:grid;gap:8px}
        .k-mu-from{margin:-6px 2px 0;font:12.5px system-ui;color:color-mix(in srgb,var(--text) 60%,transparent)}
        .k-mu-q .k-mu-row{grid-template-columns:40px minmax(0,1fr) 10px;animation:k-mu-row .35s both cubic-bezier(.2,.9,.25,1)}@keyframes k-mu-row{from{opacity:0;transform:translateY(8px)}}
        .k-mu-q .k-mu-row .k-mu-cov{width:40px}
        .k-mu-rd{width:7px;height:7px;border-radius:50%;background:color-mix(in srgb,var(--text) 18%,transparent);transition:background .3s,box-shadow .3s}
        .k-mu-row.ready .k-mu-rd{background:var(--aur1);box-shadow:0 0 0 3px color-mix(in srgb,var(--aur1) 22%,transparent)}
        .k-mu-qn{color:var(--aur1)!important}
        .k-mu-pls{display:grid;grid-auto-flow:column;grid-auto-columns:140px;gap:10px;overflow-x:auto;scrollbar-width:none;padding-bottom:4px}.k-mu-pls::-webkit-scrollbar{display:none}
        .k-mu-pl{display:grid;align-content:end;gap:2px;height:86px;padding:10px 12px;border-radius:var(--r-md,14px);text-align:left;background:linear-gradient(135deg,color-mix(in srgb,var(--aur1) 45%,var(--soft)),var(--soft));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 8%,transparent);transition:transform .15s}
        .k-mu-pl:active{transform:scale(.96)}.k-mu-pl b{font:700 14px system-ui}.k-mu-pl small{font:12px system-ui;color:color-mix(in srgb,var(--text) 65%,transparent)}
        .k-mu-pl.star{background:linear-gradient(135deg,#e0a43a,color-mix(in srgb,#e0a43a 25%,var(--soft)))}.k-mu-pl.add{background:var(--soft)}.k-mu-pl.busy{opacity:.55}
        .k-mu-drop{display:grid;place-items:center;gap:10px;padding:30px 16px;border-radius:var(--r-lg,20px);text-align:center;cursor:pointer;background:var(--soft);
          background-image:repeating-linear-gradient(90deg,color-mix(in srgb,var(--text) 22%,transparent) 0 8px,transparent 8px 14px),repeating-linear-gradient(90deg,color-mix(in srgb,var(--text) 22%,transparent) 0 8px,transparent 8px 14px),repeating-linear-gradient(0deg,color-mix(in srgb,var(--text) 22%,transparent) 0 8px,transparent 8px 14px),repeating-linear-gradient(0deg,color-mix(in srgb,var(--text) 22%,transparent) 0 8px,transparent 8px 14px);
          background-size:100% 1.5px,100% 1.5px,1.5px 100%,1.5px 100%;background-position:0 0,0 100%,0 0,100% 0;background-repeat:no-repeat;transition:background-color .2s}
        .k-mu-drop .ic{width:58px;height:58px;border-radius:50%;display:grid;place-items:center;background:var(--tile);color:var(--aur1);box-shadow:0 8px 20px -10px #000}
        .k-mu-drop b{font:700 16px system-ui}.k-mu-drop small{color:var(--muted);font:13px system-ui}.k-mu-drop.over{background-color:color-mix(in srgb,var(--aur1) 14%,var(--soft))}
        .k-mu-up{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 10px;border-radius:var(--r-md,14px);background:var(--soft)}
        .k-mu-up .ic{width:36px;height:36px;border-radius:var(--r-sm,10px);display:grid;place-items:center;background:var(--tile);color:var(--muted)}
        .k-mu-up span{min-width:0}.k-mu-up b{display:block;font:550 13.5px system-ui;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-up small{font:12px system-ui;color:var(--muted)}
        .k-mu-bar2{height:3px;border-radius:2px;margin-top:5px;background:color-mix(in srgb,var(--text) 10%,transparent);overflow:hidden}.k-mu-bar2 i{display:block;height:100%;width:40%;background:var(--aur1);border-radius:2px;animation:k-mu-ind 1.1s ease-in-out infinite}
        @keyframes k-mu-ind{0%{transform:translateX(-100%)}100%{transform:translateX(260%)}}
        .k-mu-up[data-s=ok] .ic{color:var(--canvas,#000);background:var(--text)}.k-mu-up[data-s=bad] small{color:#e26a6a}
        .k-mu-up[data-s] .k-mu-bar2{display:none}
        /* bubbly pass: rounder, softer, springy */
        .k-mu-row.saved time::after{content:"";display:inline-block;width:7px;height:7px;margin-left:7px;border-radius:50%;background:var(--aur1);vertical-align:1px}
        .k-mu-pl.dl{position:relative;overflow:hidden;background:linear-gradient(135deg,color-mix(in srgb,var(--aur1) 70%,var(--soft)),color-mix(in srgb,var(--aur1) 20%,var(--soft)))}
        .k-mu-pl.dl i{position:absolute;left:0;bottom:0;height:4px;width:calc(var(--p,0) * 100%);background:var(--text);border-radius:0 4px 4px 0;transition:width .4s;opacity:0}.k-mu-pl.dl.busy i{opacity:.8}
        .k-mu-pl.dl.busy b::after{content:"";display:inline-block;width:10px;height:10px;margin-left:7px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:k-mu-spin .8s linear infinite;vertical-align:-1px}
        .k-mu-pl.dl.done{background:var(--soft)}
        .k-mu-npm{width:100%;min-width:0}.k-mu-np .t span,.k-mu-mini>span{min-width:0;overflow:hidden}
        .k-mu-roll{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.k-mu-roll>i{font-style:normal}
        .k-mu-roll.on{text-overflow:clip;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 14px),transparent);mask-image:linear-gradient(90deg,transparent 0,#000 10px,#000 calc(100% - 14px),transparent)}
        .k-mu-roll.on>i{display:inline-block;font-style:normal;padding-left:10px;animation:k-mu-roll var(--rt,8s) ease-in-out infinite}
        @keyframes k-mu-roll{0%,18%{transform:translateX(0)}50%,68%{transform:translateX(var(--rd))}100%{transform:translateX(0)}}
        .k-mu-sent{display:grid;grid-template-columns:44px minmax(0,1fr) 40px;gap:12px;align-items:center;width:100%;padding:10px 12px;border-radius:var(--r-xl,24px);text-align:left;background:color-mix(in srgb,var(--soft) 85%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 7%,transparent);animation:k-mu-pop .45s var(--spring,ease)}
        .k-mu-sent .ic{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,var(--aur1),color-mix(in srgb,var(--aur1) 40%,var(--soft)));color:#fff}
        .k-mu-sent b,.k-mu-sent small{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.k-mu-sent b{font:700 15px system-ui}.k-mu-sent small{font:12.5px system-ui;color:var(--muted)}
        .k-mu-sent .pl{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--text);color:var(--canvas,#000)}.k-mu-sent.on .pl{opacity:.35}
        .k-mu-tuck{flex:none;margin-left:auto}
        .k-mu.stalled .k-mu-mini small,.k-mu.stalled .k-mu-np .t small{color:#e8a24a}
        html:has(.k-mu),html:has(.k-mu) body{overflow-x:hidden;max-width:100%;overscroll-behavior-x:none}
        /* iPhone pans a frame's page sideways even when nothing overflows: the player only moves up/down; rows that scroll sideways opt back in */
        html:has(.k-mu),html:has(.k-mu) body,.k-mu{touch-action:pan-y;overflow-x:clip}
        .k-mu-shelf,.k-mu-pls{touch-action:pan-x pan-y}.k-mu-seek input{touch-action:none}
        .k-mu-np{contain:paint}
        .k-mu{--mu-r:20px;--spring:cubic-bezier(.34,1.56,.64,1)}
        .k-mu :where(button){transition:transform .28s var(--spring),background-color .2s,opacity .2s}.k-mu :where(button):active{transform:scale(.94)}
        .k-mu-seg{position:relative;display:grid;grid-template-columns:1fr 1fr;padding:4px;background:color-mix(in srgb,var(--soft) 85%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 6%,transparent)}
        .k-mu-seg::before{content:"";position:absolute;top:4px;bottom:4px;left:4px;width:calc(50% - 4px);border-radius:var(--r-pill,999px);background:var(--tile);box-shadow:0 2px 10px -2px #0006,inset 0 0 0 1px color-mix(in srgb,var(--text) 8%,transparent);transition:transform .38s var(--spring)}
        .k-mu-seg:has([data-t=upload].on)::before{transform:translateX(100%)}
        .k-mu-seg button{position:relative;z-index:1;padding:8px 16px}.k-mu-seg button.on{background:none;box-shadow:none}
        .k-mu-find{height:42px;padding:0 14px;background:color-mix(in srgb,var(--soft) 85%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 6%,transparent);transition:box-shadow .25s,transform .3s var(--spring)}
        .k-mu-find:focus-within{transform:scale(1.015)}
        .k-mu-h{font:800 18px system-ui;letter-spacing:-.02em;margin-top:10px}
        .k-mu-shelf{grid-auto-columns:140px;gap:14px;padding:4px 4px 10px;overscroll-behavior-x:contain}
        .k-mu-card{transition:transform .35s var(--spring)}.k-mu-card:active{transform:scale(.95)}
        .k-mu-card .k-mu-cov{border-radius:var(--r-xl,24px);box-shadow:0 12px 26px -14px #000c,inset 0 0 0 1px color-mix(in srgb,var(--text) 8%,transparent)}
        .k-mu-play-on{width:40px;height:40px;opacity:1;transform:scale(.8);box-shadow:0 6px 16px -4px #000a}.k-mu-card:active .k-mu-play-on{transform:scale(1)}
        .k-mu-row{border-radius:var(--r-lg,20px);padding:7px 8px}.k-mu-row .k-mu-cov{border-radius:var(--r-md,14px)}
        .k-mu-row.on{background:color-mix(in srgb,var(--aur1) 13%,transparent)}
        .k-mu-btn{height:42px;padding:0 20px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 7%,transparent)}.k-mu-btn.pri{box-shadow:0 8px 20px -8px #000a}
        .k-mu-alb .k-mu-cov{border-radius:var(--r-xl,24px)}
        .k-mu-mini{border-radius:var(--r-xl,24px);padding:8px 10px 11px 8px;grid-template-columns:48px minmax(0,1fr) auto auto auto;background:color-mix(in srgb,var(--tile) 78%,transparent);backdrop-filter:blur(24px) saturate(1.6);-webkit-backdrop-filter:blur(24px) saturate(1.6);box-shadow:0 14px 34px -12px #000d,inset 0 0 0 1px color-mix(in srgb,var(--text) 9%,transparent);animation:k-mu-pop .5s var(--spring)}
        @keyframes k-mu-pop{from{opacity:0;transform:translateY(-10px) scale(.92)}}
        .k-mu-mini .k-mu-cov{width:48px;border-radius:50%;box-shadow:inset 0 0 0 3px color-mix(in srgb,#000 25%,transparent);animation:k-mu-spin 9s linear infinite;animation-play-state:paused}
        .k-mu.playing .k-mu-mini .k-mu-cov{animation-play-state:running}@keyframes k-mu-spin{to{transform:rotate(360deg)}}
        .k-mu-line{left:22px;right:22px;bottom:4px;height:4px;border-radius:4px;overflow:hidden}.k-mu-line i{border-radius:4px;background:linear-gradient(90deg,var(--aur1),var(--text));transition:width .25s linear}
        .k-mu-ib{transition:transform .28s var(--spring),background-color .2s}.k-mu-ib:active{transform:scale(.82)}
        .k-mu-np{border-radius:var(--r-pill,999px);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--text) 8%,transparent)}
        .k-mu-art .k-mu-cov{border-radius:var(--r-pill,999px);box-shadow:0 28px 60px -20px #000,inset 0 0 0 1px color-mix(in srgb,var(--text) 10%,transparent)}
        .k-mu-seek input{-webkit-appearance:none;appearance:none;height:26px;background:none}
        .k-mu-seek input::-webkit-slider-runnable-track{height:6px;border-radius:var(--r-xs,6px);background:color-mix(in srgb,var(--text) 22%,transparent)}
        .k-mu-seek input::-moz-range-track{height:6px;border-radius:var(--r-xs,6px);background:color-mix(in srgb,var(--text) 22%,transparent)}
        .k-mu-seek input::-moz-range-progress{height:6px;border-radius:var(--r-xs,6px);background:var(--text)}
        .k-mu-seek input::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;margin-top:-5px;border-radius:50%;background:var(--text);box-shadow:0 2px 8px #0008;transition:transform .25s var(--spring)}
        .k-mu-seek input::-moz-range-thumb{width:16px;height:16px;border:0;border-radius:50%;background:var(--text);box-shadow:0 2px 8px #0008}
        .k-mu-seek input:active::-webkit-slider-thumb{transform:scale(1.35)}
        .k-mu-big{width:72px;height:72px;box-shadow:0 14px 30px -10px #000c,inset 0 -3px 0 color-mix(in srgb,#000 12%,transparent)}
        .k-mu.playing .k-mu-big{animation:k-mu-breathe 2.6s ease-in-out infinite}@keyframes k-mu-breathe{50%{transform:scale(1.04)}}
        .k-mu-pull{margin-top:2px;padding:5px 14px;border-radius:var(--r-pill,999px);background:color-mix(in srgb,var(--text) 9%,transparent);flex-direction:row;gap:5px}
        .k-mu-q .k-mu-row{background:color-mix(in srgb,var(--tile) 35%,transparent);margin-bottom:2px}
        .k-mu-row.ready .k-mu-rd{animation:k-mu-ready .5s var(--spring)}@keyframes k-mu-ready{from{transform:scale(0)}}
        .k-mu-pl{border-radius:var(--r-xl,24px);height:92px}
        .k-mu-pls{overscroll-behavior-x:contain;padding:2px 2px 8px}
        .k-mu-drop{border-radius:var(--r-xl,24px)}.k-mu-drop .ic{animation:k-mu-float 3s ease-in-out infinite}@keyframes k-mu-float{50%{transform:translateY(-5px)}}
        .k-mu-up{border-radius:var(--r-lg,20px)}
        @media (prefers-reduced-motion:reduce){.k-mu *{animation:none!important;transition:none!important}}
      </style>`);
      const fmt = (s) => !isFinite(s) || !s ? "0:00" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
      // Music started from a reply plays in the chat's top-bar player; the reply keeps a small card (tap to play it there again).
      const wants = (Array.isArray(opts.queue) && opts.queue.length) || opts.play != null || opts.shuffle;
      if (wants && !opts.compact) {
        const ask = { queue: Array.isArray(opts.queue) ? opts.queue : undefined, label: opts.label, play: opts.play, shuffle: opts.shuffle };
        const n = Array.isArray(opts.queue) ? opts.queue.length : 0, name = opts.label || (typeof opts.play === "string" && opts.play) || (typeof opts.shuffle === "string" && opts.shuffle) || (opts.shuffle ? "Shuffle" : "Music");
        const live = window.__VIEW_LIVE !== false, card = add(`<button class="k-mu-sent${live ? " on" : ""}"><span class="ic">${ico("note", 20)}</span><span><b>${esc(name)}</b><small>${live ? "Playing in the top bar" : "Tap to play in the top bar"}${n ? ` · ${n} songs` : ""}</small></span><span class="pl">${ico("play", 18)}</span></button>`);
        const send = () => { parent.postMessage({ ctView: ID, musicToDock: ask }, "*"); card.classList.add("on"); card.querySelector("small").textContent = `Playing in the top bar${n ? ` · ${n} songs` : ""}`; };
        card.addEventListener("click", send); if (live) send();
        return card;
      }
      const root = add(`<div class="k-mu">
        <div class="k-mu-top"><div class="k-mu-seg"><button data-t="play">Listen</button><button data-t="upload">Upload</button></div>
          <label class="k-mu-find">${ico("search", 18)}<input type="search" placeholder="Songs, albums, artists" enterkeyhint="search" aria-label="Search music"></label></div>
        <div class="k-mu-body"></div><div class="k-mu-upl" hidden></div></div>`);
      const q = root.querySelector("input"), body = root.querySelector(".k-mu-body"), upl = root.querySelector(".k-mu-upl"), find = root.querySelector(".k-mu-find");
      q.value = opts.q || "";
      const show = (t) => { root.querySelectorAll(".k-mu-seg button").forEach((b) => b.classList.toggle("on", b.dataset.t === t)); body.hidden = t !== "play"; find.hidden = t !== "play"; upl.hidden = t !== "upload"; if (mini) mini.hidden = t !== "play" || npOpen; };
      root.querySelector(".k-mu-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(b.dataset.t); });
      const arts = new Map();
      const art = (el, id) => { if (!el || !id) return; const set = (u) => { el.style.backgroundImage = `url("${u}")`; el.classList.add("ok"); }; if (!arts.has(id)) arts.set(id, blobUrl(`/local/music/art/${id}`)); arts.get(id).then(set, () => el.classList.add("ok")); return arts.get(id); };
      const paint = (box) => box.querySelectorAll("[data-art]").forEach((el) => { art(el, el.dataset.art); el.removeAttribute("data-art"); });
      // ---- player state
      const audio = new Audio(); audio.preload = "auto";
      let queue = [], orig = null, from = "", at = -1, shuffle = false, loadTok = 0, mini = null, np = null, npOpen = false, view = null;
      // Songs load whole before they play, so skipping waited on a download. The next 10 in the queue (plus the one before) download
      // in the background, one after another, so next/prev and taps in Up next start at once. Shuffle is a real reordered queue, so
      // "next" is known ahead of time.
      const AHEAD = 10, KEEP = AHEAD + 3, songs = new Map(), ready = new Set(), saved = new Set(); // saved: kept on this phone for good by the page
      // The phone's link to the laptop drops downloads now and then (Tailscale, screen lock): try each song 3 times before giving up.
      const fetchSong = async (id) => { let last; for (const wait of [0, 1200, 3500]) { if (wait) await new Promise((r) => setTimeout(r, wait)); try { return await blobUrl(`/local/music/stream/${id}`); } catch (e) { last = e; if (/Not a music path|Not allowed/.test(e.message)) break; } } throw last; };
      const song = (id) => { if (!songs.has(id)) { const pr = fetchSong(id); pr.then(() => { ready.add(id); saved.add(id); dots(); }, () => songs.delete(id)); songs.set(id, pr); } else { const pr = songs.get(id); songs.delete(id); songs.set(id, pr); } trim(); return songs.get(id); };
      const trim = () => { for (const [id, pr] of songs) { if (songs.size <= KEEP) break; if (id === cur()?.id) continue; songs.delete(id); ready.delete(id); pr.then((u) => { if (audio.src !== u) URL.revokeObjectURL(u); }, () => {}); } };
      const ahead = () => { const ids = []; for (let k = 1; k <= AHEAD && k < queue.length; k++) { const j = at + k; if (j >= queue.length && !shuffle) break; ids.push(queue[j % queue.length].id); } if (at > 0) ids.push(queue[at - 1].id); return [...new Set(ids)].filter((id) => id !== cur()?.id); };
      const blobUrlCached = (id) => song(id); // the playing song comes from the same cache as the downloads ahead
      let warmTok = 0;
      const warm = async () => { const t = ++warmTok; for (const id of ahead()) { if (t !== warmTok) return; await song(id).catch(() => {}); } };
      const dots = () => { root.querySelectorAll(".k-mu-row[data-id]").forEach((r) => r.classList.toggle("saved", saved.has(r.dataset.id))); offline(); if (!np) return; np.querySelectorAll(".k-mu-q .k-mu-row").forEach((r) => r.classList.toggle("ready", ready.has(r.dataset.id) || saved.has(r.dataset.id))); const c = np.querySelector(".k-mu-qn"); if (c) { const n = ahead().filter((id) => ready.has(id)).length; c.textContent = n ? `${n} ready` : ""; } };
      call({ op: "stored" }).then((r) => { for (const id of r.data?.ids || []) saved.add(id); dots(); }, () => {});
      // "Download all": every song in the library kept on this phone, one after another (the page stores them; nothing moves into this view).
      let library = null, dl = false;
      const allSongs = async () => library ||= (await Promise.all(((await get("/local/music/api/albums?type=alphabeticalByName")).albums || []).map((a) => get(`/local/music/api/album/${a.id}`).then((x) => x.songList || [], () => [])))).flat();
      const offline = () => { const b = root.querySelector("[data-a=dlall]"); if (!b || dl) return; const n = library ? library.filter((x) => saved.has(x.id)).length : saved.size;
        b.querySelector("b").textContent = library && n >= library.length ? "All on your phone" : "Download all"; b.querySelector("small").textContent = library ? `${n} of ${library.length} on your phone` : `${n} on your phone`; b.classList.toggle("done", !!library && n >= library.length); };
      const downloadAll = async (b) => { if (dl) return; dl = true; b.classList.add("busy");
        try { const all = await allSongs(); let n = all.filter((x) => saved.has(x.id)).length;
          for (const x of all) { if (saved.has(x.id)) continue; b.querySelector("small").textContent = `${n} of ${all.length} · saving…`; b.style.setProperty("--p", n / all.length);
            for (const wait of [0, 1500, 4000]) { if (wait) await new Promise((r) => setTimeout(r, wait)); try { await call({ op: "save", path: `/local/music/stream/${x.id}` }); saved.add(x.id); n++; break; } catch {} } dots(); }
        } catch {} dl = false; b.classList.remove("busy"); b.style.setProperty("--p", 1); dots(); };
      const cur = () => queue[at];
      const eq = () => `<span class="k-mu-eq${audio.paused ? " paused" : ""}"><i></i><i></i><i></i></span>`;
      const songRow = (x, i, numbered) => `<button class="k-mu-row" data-i="${i}" data-id="${esc(x.id)}">${numbered ? `<span class="n">${x.track || i + 1}</span>` : `<i class="k-mu-cov" data-art="${esc(x.art || "")}"></i>`}<span><b>${esc(x.title || "")}</b><small>${esc(numbered ? (x.artist || "") : [x.artist, x.album].filter(Boolean).join(" · "))}</small></span><time>${fmt(x.duration)}</time></button>`;
      const marks = () => { root.querySelectorAll(".k-mu-row[data-id]").forEach((r) => r.classList.toggle("saved", saved.has(r.dataset.id))); root.querySelectorAll(".k-mu-row").forEach((r) => { const on = r.dataset.id === cur()?.id; r.classList.toggle("on", on); const n = r.querySelector(".n"); if (n) { if (on) { n.dataset.n ??= n.textContent; n.innerHTML = eq(); } else if (n.dataset.n) { n.textContent = n.dataset.n; delete n.dataset.n; } } }); };
      const ppIcons = () => { root.querySelectorAll("[data-a=pp]").forEach((b) => (b.innerHTML = ico(audio.paused ? "play" : "pause", b.classList.contains("k-mu-big") ? 30 : 22))); root.querySelectorAll(".k-mu-eq").forEach((e) => e.classList.toggle("paused", audio.paused)); };
      const drawMini = () => {
        const s = cur(); if (!s && !opts.compact) return;
        if (!mini) { mini = document.createElement("div"); mini.className = "k-mu-mini"; root.append(mini); }
        // Slim viewer with nothing on: offer the last song (or a shuffle) so one tap starts music.
        if (!s) { mini.classList.add("idle"); mini.innerHTML = `<i class="k-mu-cov k-mu-note">${ico("note", 22)}</i><span><b class="k-mu-roll"><i>${esc(last?.title || "Your library")}</i></b><small>${esc(last ? "Resume" + (last.artist ? " · " + last.artist : "") : "Tap play to shuffle")}</small></span><button class="k-mu-ib" data-a="ipp" aria-label="Play">${ico("play", 22)}</button><button class="k-mu-ib" data-a="grow" aria-label="Open the library">${ico("list")}</button><button class="k-mu-ib" data-a="collapse" aria-label="Tuck the player away">${ico("down")}</button>`; mini.hidden = false; roll(mini.querySelector(".k-mu-roll")); return; }
        mini.classList.remove("idle");
        mini.innerHTML = `<i class="k-mu-cov"></i><span><b class="k-mu-roll"><i>${esc(s.title || "")}</i></b><small>${esc(s.artist || "")}</small></span><button class="k-mu-ib" data-a="pp" aria-label="Play or pause"></button><button class="k-mu-ib" data-a="next" aria-label="Next">${ico("next")}</button>${opts.compact ? `<button class="k-mu-ib" data-a="collapse" aria-label="Tuck the player away">${ico("down")}</button>` : ""}<div class="k-mu-line"><i></i></div>`;
        art(mini.querySelector(".k-mu-cov"), s.art); mini.hidden = npOpen || body.hidden; ppIcons(); if (stall) stalled(true); roll(mini.querySelector(".k-mu-roll"));
      };
      // A title still too long for its line slides back and forth (pauses at each end) instead of widening the player.
      const roll = (el) => { if (!el) return; el.classList.remove("on"); requestAnimationFrame(() => { const inner = el.firstElementChild; if (!inner || !el.clientWidth) return; const over = inner.scrollWidth - el.clientWidth + 14;
        if (over > 4) { el.style.setProperty("--rd", `${-over}px`); el.style.setProperty("--rt", `${Math.max(6, over / 18)}s`); el.classList.add("on"); } }); };
      let rollT; addEventListener("resize", () => { clearTimeout(rollT); rollT = setTimeout(() => root.querySelectorAll(".k-mu-roll").forEach(roll), 180); }); // not every frame while the dock resizes
      let npSong = null;
      const buildNp = () => {
        np.innerHTML = `<div class="hd"><button class="k-mu-ib" data-a="close" aria-label="Close">${ico("down")}</button><span class="al"></span><button class="k-mu-ib" data-a="toQueue" aria-label="Up next">${ico("list")}</button></div>
          <div class="k-mu-sc"><div class="k-mu-npm">
            <div class="k-mu-art"><i class="k-mu-cov"></i></div>
            <div class="t"><span><b class="k-mu-roll"><i></i></b><small></small></span><button class="k-mu-ib" data-a="star" aria-label="Star"></button></div>
            <div class="k-mu-seek"><input type="range" min="0" max="1000" value="0" aria-label="Position"><div><span class="a">0:00</span><span class="b">0:00</span></div></div>
            <div class="k-mu-ctl"><button class="k-mu-ib" data-a="shuffle" aria-label="Shuffle">${ico("shuffle")}</button><button class="k-mu-ib" data-a="prev" aria-label="Previous">${ico("prev", 28)}</button><button class="k-mu-big" data-a="pp" aria-label="Play or pause"></button><button class="k-mu-ib" data-a="next" aria-label="Next">${ico("next", 28)}</button><span class="k-mu-ib"></span></div>
            <button class="k-mu-pull" data-a="toQueue"><i>${ico("up", 16)}</i>Up next</button></div>
            <div class="k-mu-q"><div class="k-mu-h">Up next<small class="k-mu-qn"></small></div><div class="k-mu-from"></div><div class="k-mu-list k-mu-ql"></div>
              <div class="k-mu-h">Playlists<small></small></div><div class="k-mu-pls"></div></div></div>`;
        np.querySelector("input").addEventListener("input", (e) => { if (audio.duration) audio.currentTime = (e.target.value / 1000) * audio.duration; });
        const sc = np.querySelector(".k-mu-sc"); sc.addEventListener("scroll", () => np.classList.toggle("deep", sc.scrollTop > 40), { passive: true });
        lists();
      };
      const drawQueue = () => {
        if (!np) return; const box = np.querySelector(".k-mu-ql"); if (!box) return;
        const n = Math.min(40, queue.length - 1), rows = [];
        for (let k = 1; k <= n; k++) { const j = at + k; if (j >= queue.length && !shuffle) break; const x = queue[j % queue.length]; rows.push(`<button class="k-mu-row" data-qi="${j % queue.length}" data-id="${esc(x.id)}" style="animation-delay:${Math.min(k, 12) * 28}ms"><i class="k-mu-cov" data-art="${esc(x.art || "")}"></i><span><b>${esc(x.title || "")}</b><small>${esc(x.artist || "")}</small></span><i class="k-mu-rd" title="Downloaded"></i></button>`); }
        box.innerHTML = rows.join("") || `<div class="k-mu-empty" style="padding:14px">Nothing after this song</div>`;
        np.querySelector(".k-mu-from").textContent = from ? `Playing from ${from}${shuffle ? " · shuffled" : ""}` : shuffle ? "Shuffled" : "";
        paint(box); dots();
      };
      const lists = async () => {
        const box = np?.querySelector(".k-mu-pls"); if (!box) return;
        const pl = await get("/local/music/api/playlists").then((r) => r.playlists || [], () => []);
        const card = (id, name, sub, cls = "") => `<button class="k-mu-pl ${cls}" data-pl="${esc(id)}"><b>${esc(name)}</b><small>${esc(sub)}</small></button>`;
        box.innerHTML = card("*starred", "Starred songs", "your favorites", "star") + pl.map((l) => card(l.id, l.name, `${l.songs || 0} songs`)).join("") + `<button class="k-mu-pl add" data-a="saveq"><b>+ Save queue</b><small>as a playlist</small></button>`;
        box.insertAdjacentHTML("afterbegin", `<button class="k-mu-pl dl" data-a="dlall"><b>Download all</b><small>…</small><i></i></button>`); allSongs().then(offline, () => {}); offline();
      };
      const drawNp = () => {
        const s = cur(); if (!s || !np) return;
        if (!np.firstChild) buildNp();
        np.querySelector(".al").textContent = s.album || from || "Now playing";
        const t = np.querySelector(".t"); t.querySelector("b i").textContent = s.title || ""; t.querySelector("small").textContent = [s.artist, s.credit && `prod. ${s.credit}`].filter(Boolean).join(" · "); roll(t.querySelector(".k-mu-roll"));
        const st = np.querySelector("[data-a=star]"); st.classList.toggle("on", !!s.starred); st.innerHTML = ico(s.starred ? "starOn" : "star");
        np.querySelector("[data-a=shuffle]").classList.toggle("on", shuffle);
        np.querySelector(".b").textContent = "-" + fmt(s.duration);
        if (npSong !== s.id) { npSong = s.id; const w = np.querySelector(".k-mu-art"), c = document.createElement("i"); c.className = "k-mu-cov in"; w.querySelectorAll(".k-mu-cov").forEach((o) => { o.classList.add("out"); setTimeout(() => o.remove(), 380); }); w.append(c);
          art(c, s.art)?.then((u) => np.style.setProperty("--np-art", `url("${u}")`), () => {}); }
        drawQueue(); ppIcons(); if (stall) stalled(true);
      };
      const openNp = (on) => {
        npOpen = on;
        if (on) { if (!np) { np = document.createElement("div"); np.className = "k-mu-np"; root.insertBefore(np, root.querySelector(".k-mu-top").nextSibling); } drawNp(); np.hidden = false; body.hidden = true; find.hidden = true; np.classList.remove("rise"); void np.offsetWidth; np.classList.add("rise"); }
        else { if (np) np.hidden = true; body.hidden = false; find.hidden = false; }
        if (mini) { mini.hidden = on; if (!on) roll(mini.querySelector(".k-mu-roll")); }
      };
      // Lock screen / Control Center: song name, cover and next/previous instead of ±10s. Set here and mirrored by the page (phones read either).
      const ms = navigator.mediaSession;
      const tellPage = (m) => parent.postMessage({ ctView: ID, musicMeta: m }, "*");
      const nowPlaying = (s) => {
        const meta = { id: s.id, title: s.title || "", artist: s.artist || "", album: s.album || "", art: s.art || "" };
        tellPage(meta); if (lastBox) { last = meta; lastBox.set("last", meta).catch(() => {}); }
        if (!ms || typeof MediaMetadata === "undefined") return;
        const put = (src) => { try { ms.metadata = new MediaMetadata({ title: meta.title, artist: meta.artist, album: meta.album, artwork: src ? [{ src, sizes: "512x512" }] : [] }); } catch {} };
        put(""); if (s.art) art(document.createElement("i"), s.art)?.then((u) => { if (cur()?.id === s.id) put(u); }, () => {});
      };
      const act = (op) => { if (op === "next") return go(nextIdx()); if (op === "prev") return audio.currentTime > 4 ? (audio.currentTime = 0) : go(at - 1); if (op === "pause") return audio.pause(); if (op === "resume") return stall ? go(at) : audio.play().catch(() => {}); };
      if (ms) for (const [k, op] of [["nexttrack", "next"], ["previoustrack", "prev"], ["play", "resume"], ["pause", "pause"]]) try { ms.setActionHandler(k, () => act(op)); } catch {}
      if (ms) for (const k of ["seekforward", "seekbackward"]) try { ms.setActionHandler(k, null); } catch {}
      const state = () => { const st = audio.paused ? "paused" : "playing"; if (ms) try { ms.playbackState = st; if (audio.duration) ms.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch {} tellPage({ state: st, duration: audio.duration || 0, position: audio.currentTime || 0 }); };
      const go = async (i) => {
        if (!queue.length) return; if (i >= queue.length) i = 0; if (i < 0) i = queue.length - 1;
        at = i; stall = false; root.classList.remove("stalled"); const s = cur(), tok = ++loadTok; drawMini(); if (npOpen) drawNp(); marks();
        root.querySelectorAll("[data-a=pp]").forEach((b) => (b.style.opacity = ".5"));
        nowPlaying(s);
        try { const u = await blobUrlCached(s.id); if (tok !== loadTok) return; audio.src = u; warm(); await audio.play(); call({ op: "manage", action: "scrobble", ids: [s.id] }).catch(() => {}); }
        catch (e) { if (tok !== loadTok) return; ppIcons(); root.querySelectorAll("[data-a=pp]").forEach((b) => b.classList.add("k-mu-nudge")); if (e.name !== "NotAllowedError") stalled(true); } // NotAllowed: the phone wants one tap first
        root.querySelectorAll("[data-a=pp]").forEach((b) => (b.style.opacity = ""));
      };
      // A song that still couldn't download: say so on the player itself (no stacking notes) and retry on tap, when the chat comes back on screen, or when the phone is back online.
      let stall = false;
      const stalled = (on) => { stall = on; root.classList.toggle("stalled", on); const msg = "Connection dropped · tap play to retry"; for (const el of [mini?.querySelector("small"), np?.querySelector(".t small")]) if (el) el.textContent = on ? msg : cur()?.artist || ""; };
      const retry = () => { if (stall && cur()) go(at); };
      addEventListener("online", retry); addEventListener("message", (e) => { if (e.source === parent && e.data?.ctVisible === true) retry(); });
      const nextIdx = () => at + 1; // go() wraps; shuffle already reordered the queue, so the next song is downloaded ahead
      const setQueue = (list, shuf, label = "") => { orig = shuf ? list.slice() : null; queue = shuf ? mix(list) : list.slice(); shuffle = !!shuf; from = label; };
      const setShuffle = (on) => { const c = cur(); if (on === shuffle) return;
        if (on) { orig = queue.slice(); const rest = mix(queue.filter((_, k) => k !== at)); queue = c ? [c, ...rest] : rest; at = c ? 0 : -1; }
        else { queue = orig || queue; orig = null; at = c ? Math.max(0, queue.findIndex((x) => x.id === c.id)) : -1; }
        shuffle = on; warm(); drawNp(); };
      const startQueue = (list, i = 0, shuf = false, label = view?.label || "") => { setQueue(list, shuf, label); go(shuf ? 0 : i); };
      audio.addEventListener("play", () => root.querySelectorAll(".k-mu-nudge").forEach((b) => b.classList.remove("k-mu-nudge")));
      audio.addEventListener("play", ppIcons); audio.addEventListener("pause", ppIcons);
      audio.addEventListener("play", state); audio.addEventListener("pause", state); audio.addEventListener("loadedmetadata", state);
      audio.addEventListener("timeupdate", () => {
        const d = audio.duration, t = audio.currentTime; if (!d) return;
        const l = mini?.querySelector(".k-mu-line i"); if (l) l.style.width = `${(t / d) * 100}%`;
        if (npOpen && np) { const r = np.querySelector("input"); if (r && document.activeElement !== r) r.value = Math.round((t / d) * 1000); const a = np.querySelector(".a"), b = np.querySelector(".b"); if (a) a.textContent = fmt(t); if (b) b.textContent = "-" + fmt(d - t); }
      });
      audio.addEventListener("ended", () => { if (at < queue.length - 1 || shuffle) go(nextIdx()); });
      audio.addEventListener("play", () => np?.classList.remove("paused")); audio.addEventListener("pause", () => np?.classList.add("paused"));
      audio.addEventListener("play", () => root.classList.add("playing")); audio.addEventListener("pause", () => root.classList.remove("playing"));
      root.addEventListener("click", async (e) => {
        const a = e.target.closest("[data-a]")?.dataset.a;
        if (a) { e.stopPropagation();
          if (a === "pp") { if (stall || !audio.src) return go(at < 0 ? 0 : at); return audio.paused ? audio.play().catch(() => {}) : audio.pause(); }
          if (a === "next") return go(nextIdx());
          if (a === "prev") return audio.currentTime > 3 ? (audio.currentTime = 0) : go(at - 1);
          if (a === "shuffle") return setShuffle(!shuffle);
          if (a === "dlall") return downloadAll(e.target.closest("button"));
          if (a === "toQueue") { const sc = np?.querySelector(".k-mu-sc"); return sc?.scrollTo({ top: sc.scrollTop > 40 ? 0 : sc.querySelector(".k-mu-npm").offsetHeight, behavior: "smooth" }); }
          if (a === "saveq") { const name = `Queue · ${new Date().toLocaleDateString([], { month: "short", day: "numeric" })} ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`; const b = e.target.closest("button"); b.querySelector("b").textContent = "Saving…";
            return call({ op: "manage", action: "createPlaylist", name, ids: queue.slice(0, 500).map((x) => x.id) }).then(() => lists(), (er) => { b.querySelector("b").textContent = er.message; }); }
          if (a === "close") { if (opts.compact) return slimDown(); return openNp(false); }
          if (a === "grow") return unfold();
          if (a === "ipp") return runQuick(last?.title || "", !last);
          if (a === "collapse") return tuck();
          if (a === "dock") { audio.pause(); return parent.postMessage({ ctView: ID, musicDock: "close" }, "*"); }
          if (a === "star") { const s = cur(); s.starred = !s.starred; drawNp(); return call({ op: "manage", action: s.starred ? "star" : "unstar", ids: [s.id] }).catch(() => {}); }
          if (a === "back") return view?.back?.();
          if (a === "playall") return startQueue(view.list, 0, false);
          if (a === "shufall") return startQueue(view.list, 0, true);
          if (a === "toUpload") return show("upload");
          if (a === "fresh") { show("play"); q.value = ""; return home(); }
          return;
        }
        const qr = e.target.closest("[data-qi]"); if (qr) return go(Number(qr.dataset.qi));
        const pl = e.target.closest("[data-pl]"); if (pl) { const id = pl.dataset.pl; pl.classList.add("busy");
          const list = id === "*starred" ? await get("/local/music/api/albums?type=starred").then(async (r) => (await Promise.all((r.albums || []).map((a) => get(`/local/music/api/album/${a.id}`).then((x) => x.songList || [], () => [])))).flat(), () => []) : await get(`/local/music/api/playlist/${id}`).then((r) => r.songList || [], () => []);
          pl.classList.remove("busy"); if (!list.length) return kit.note("That playlist is empty", "warn"); setQueue(list, shuffle, pl.querySelector("b").textContent); go(0); return np?.querySelector(".k-mu-sc")?.scrollTo({ top: 0, behavior: "smooth" }); }
        if (e.target.closest(".k-mu-mini")) { if (root.classList.contains("compact")) return unfold(); return openNp(true); }
        const row = e.target.closest(".k-mu-row"); if (row && view?.list) return startQueue(view.list, Number(row.dataset.i));
        const card = e.target.closest(".k-mu-card"); if (card) return openAlbum(card.dataset.id);
      });
      // ---- screens
      const shelf = (title, list, note = "") => !list.length ? "" : `<div class="k-mu-h">${esc(title)}<small>${esc(note)}</small></div><div class="k-mu-shelf">${list.map((x) => `<button class="k-mu-card" data-id="${esc(x.id)}"><i class="k-mu-cov" data-art="${esc(x.art || "")}"><span class="k-mu-play-on">${ico("play", 18)}</span></i><b>${esc(x.name || "")}</b><small>${esc(x.artist || "")}</small></button>`).join("")}</div>`;
      const skeleton = () => `<div class="k-mu-h">&nbsp;</div><div class="k-mu-shelf">${'<div class="k-mu-card"><i class="k-mu-cov"></i></div>'.repeat(4)}</div>`;
      const say = (title, line, btn) => `<div class="k-mu-empty">${ico("note", 34)}<b>${esc(title)}</b><span>${esc(line)}</span>${btn || ""}</div>`;
      const home = async () => {
        view = null; body.innerHTML = skeleton();
        try {
          const st = await get("/local/music/api/status");
          if (!st.connected) { body.innerHTML = say("Music isn't signed in", "Open Music on the Desktop once to sign in."); return; }
          if (!st.songs) { body.innerHTML = say(st.scanning ? "Adding your songs…" : "Your library is empty", st.scanning ? "This takes a moment." : "Upload songs from your phone or laptop.", `<button class="k-mu-btn pri" data-a="toUpload">Upload songs</button>`); if (!opts.tab && !st.scanning) show("upload"); return; }
          const [rec, nw, fav] = await Promise.all(["recent", "newest", "starred"].map((t) => get(`/local/music/api/albums?type=${t}`).catch(() => ({ albums: [] }))));
          body.innerHTML = shelf("Jump back in", (rec.albums || []).slice(0, 12)) + shelf("New in your library", (nw.albums || []).slice(0, 16), `${st.songs} songs`) + shelf("Starred", (fav.albums || []).slice(0, 12));
          paint(body);
        } catch (e) { body.innerHTML = say("Couldn't load music", e.message); }
      };
      const openAlbum = async (id) => {
        const prev = body.innerHTML, sc = body.querySelector(".k-mu-shelf")?.scrollLeft;
        body.innerHTML = `<div class="k-mu-alb"><i class="k-mu-cov"></i><div><h2>&nbsp;</h2></div></div>`;
        try {
          const a = await get(`/local/music/api/album/${id}`), list = a.songList || [];
          view = { list, label: a.name || "", back: () => { body.innerHTML = prev; paint(body); view = null; marks(); } };
          const mins = Math.round(list.reduce((s, x) => s + (x.duration || 0), 0) / 60);
          body.innerHTML = `<div class="k-mu-alb-wrap"><button class="k-mu-back" data-a="back">${ico("back", 18)}Back</button>
            <div class="k-mu-alb"><i class="k-mu-cov" data-art="${esc(a.art || "")}"></i><div><h2>${esc(a.name || "")}</h2><p>${esc([a.artist, a.year, `${list.length} songs, ${mins} min`].filter(Boolean).join(" · "))}</p>
            <div class="k-mu-acts"><button class="k-mu-btn pri" data-a="playall">${ico("play", 18)}Play</button><button class="k-mu-btn" data-a="shufall">${ico("shuffle", 16)}Shuffle</button></div></div></div>
            <div class="k-mu-list">${list.map((x, i) => songRow(x, i, true)).join("")}</div></div>`;
          paint(body); marks();
        } catch (e) { body.innerHTML = say("Couldn't open that album", e.message); }
      };
      let qt = 0;
      const search = async () => {
        const v = q.value.trim(); if (!v) return home();
        try {
          const r = await get(`/local/music/api/search?q=${encodeURIComponent(v)}`); if (q.value.trim() !== v) return;
          const songs = r.songs || [];
          view = { list: songs, label: `“${v}”` };
          body.innerHTML = (songs.length ? `<div class="k-mu-h">Songs<small>${songs.length}</small></div><div class="k-mu-list">${songs.slice(0, 20).map((x, i) => songRow(x, i, false)).join("")}</div>` : "") + shelf("Albums", r.albums || []) || say("No matches", `Nothing for “${v}” yet.`);
          paint(body); marks();
        } catch (e) { body.innerHTML = say("Search failed", e.message); }
      };
      q.addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(search, 280); });
      q.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(qt); search(); q.blur(); } });
      // ---- Upload
      upl.innerHTML = `<label class="k-mu-drop"><span class="ic">${ico("note", 28)}</span><b>Choose songs</b><small>or drop them here · up to 150 MB each</small><input type="file" accept="audio/*,.mp3,.m4a,.flac,.ogg,.opus,.wav,.aac" multiple hidden></label><div class="k-mu-list k-mu-ups"></div>`;
      const inp = upl.querySelector("input"), drop = upl.querySelector(".k-mu-drop"), ups = upl.querySelector(".k-mu-ups");
      const mb = (n) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
      const send = async (files) => {
        let added = 0;
        const rows = files.map((fl) => { const r = document.createElement("div"); r.className = "k-mu-up"; r.innerHTML = `<span class="ic">${ico("note", 18)}</span><span><b>${esc(fl.name)}</b><small>${mb(fl.size)} · waiting</small><div class="k-mu-bar2"><i></i></div></span><span class="st"></span>`; ups.append(r); return r; });
        for (const [k, fl] of files.entries()) {
          const row = rows[k], tag = (t, st) => { row.querySelector("small").textContent = `${mb(fl.size)} · ${t}`; if (st) row.dataset.s = st; if (st === "ok") row.querySelector(".ic").innerHTML = ico("check", 18); };
          if (!/\.(mp3|m4a|flac|ogg|opus|wav|aac)$/i.test(fl.name)) { tag("not an audio file", "bad"); continue; }
          if (fl.size > 150 * 1024 * 1024) { tag("over 150 MB", "bad"); continue; }
          tag("uploading…");
          try { const b = await fl.arrayBuffer(); await call({ op: "upload", name: fl.name, data: b }, [b]); tag("added", "ok"); added++; } catch (e) { tag(e.message, "bad"); }
        }
        if (added) { const d = document.createElement("div"); d.className = "k-mu-empty"; d.style.padding = "10px"; d.innerHTML = `<span>${added} song${added > 1 ? "s" : ""} added</span><button class="k-mu-btn pri" data-a="fresh">${ico("play", 18)}Go listen</button>`; ups.append(d); }
      };
      inp.addEventListener("change", () => { send([...inp.files]); inp.value = ""; });
      drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("over"));
      drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); send([...(e.dataTransfer?.files || [])]); });
      // Quick start: kit.music({ play: "witt" }) picks the best artist → album → song match and plays it; { shuffle: true } plays the
      // library at random (or { shuffle: "witt" }). The chat page can also send typed commands (play/shuffle/pause/resume/next/prev).
      const norm = (x) => String(x || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, "").trim();
      const mix = (l) => { const a = l.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
      const quick = async (query, shuf) => {
        const v = norm(query);
        if (!v) { const al = ((await get("/local/music/api/albums?type=random")).albums || []).slice(0, 6); const lists = await Promise.all(al.map((a) => get(`/local/music/api/album/${a.id}`).then((x) => x.songList || [], () => []))); const all = mix(lists.flat());
          if (!all.length) throw new Error("No songs yet"); setQueue(all, true, "your library"); return go(0); }
        const r = await get(`/local/music/api/search?q=${encodeURIComponent(query)}`), songs = r.songs || [], albums = r.albums || [];
        const hit = (x) => { const n = norm(x); return n === v ? 3 : n.startsWith(v) ? 2 : n.includes(v) ? 1 : 0; };
        const best = Math.max(0, ...songs.map((x) => hit(x.artist)));
        let list = best ? songs.filter((x) => hit(x.artist) === best) : [], label = list[0]?.artist;
        if (!list.length) { const al = albums.map((a) => [hit(a.name) || hit(a.artist), a]).sort((x, y) => y[0] - x[0])[0]; if (al?.[0]) { const a = await get(`/local/music/api/album/${al[1].id}`); list = a.songList || []; label = a.name; } }
        if (!list.length) { list = songs.filter((x) => hit(x.title)); label = list[0]?.title; }
        if (!list.length) list = songs;
        if (!list.length) throw new Error(`No match for “${query}”`);
        setQueue(list, best || shuf, label || ""); await go(0); return label;
      };
      const runQuick = (q, shuf) => quick(q, shuf).then(() => { if (!root.classList.contains("compact")) openNp(true); }).catch((e) => kit.note(e.message, "warn"));
      addEventListener("message", (e) => { const c = e.data?.ctMusicCmd; if (!c || e.source !== parent) return;
        if (c.op === "slim") return slimDown();
        if (c.op === "open") return unfold(); if (c.op === "collapse") return tuck();
        if (c.op === "queue" && Array.isArray(c.queue) && c.queue.length) { setQueue(c.queue.map(tidy), !!c.shuffle, String(c.label || "")); return go(0); }
        if (c.op === "play" || c.op === "shuffle") return runQuick(c.q || "", c.op === "shuffle");
        if (c.op === "pause") return audio.pause(); if (c.op === "resume") return stall ? go(at) : audio.src ? audio.play().catch(() => {}) : runQuick("", true);
        if (c.op === "next" || c.op === "prev") return act(c.op); });
      // Docked player has three sizes: tucked into the island's note, a slim pill, and the full player (grows from the pill).
      let last = null; const lastBox = opts.compact ? kit.store("music-last") : null;
      if (opts.compact) { root.classList.add("compact"); lastBox.get().then((d) => { if (d?.last?.title) { last = d.last; if (!cur()) drawMini(); } }, () => {}); drawMini(); }
      if (opts.compact) root.querySelector(".k-mu-top").insertAdjacentHTML("beforeend", `<button class="k-mu-ib k-mu-tuck" data-a="collapse" aria-label="Tuck the player away">${ico("down")}</button>`);
      // In the chat's top bar the player tucks into the island (compact) and drops down from it when opened.
      const tuck = () => { parent.postMessage({ ctView: ID, musicDock: "tuck" }, "*"); setTimeout(() => { openNp(false); root.classList.add("compact"); drawMini(); }, 300); }; // the page flies it into the note first
      const unfold = () => { root.classList.remove("compact"); fitH(); if (cur()) openNp(true); else show("play"); parent.postMessage({ ctView: ID, musicDock: "big" }, "*"); };
      const slimDown = () => { if (root.classList.contains("compact")) { drawMini(); return parent.postMessage({ ctView: ID, musicDock: "slim" }, "*"); }
        parent.postMessage({ ctView: ID, musicDock: "slimming" }, "*"); // the page folds the big player down first, then it swaps to the pill
        setTimeout(() => { openNp(false); root.classList.add("compact"); drawMini(); parent.postMessage({ ctView: ID, musicDock: "slim" }, "*"); }, 220); };
      // Swipe the pill up to grow it, down to tuck it; swipe the full player's top bar down to shrink back to the pill.
      if (opts.compact) { let y0 = null, on = null, raf = 0, last = 0;
        const drag = (v) => { last = v; if (!raf) raf = requestAnimationFrame(() => { raf = 0; parent.postMessage({ ctView: ID, musicDrag: last }, "*"); }); }; // the page moves the player with your finger
        root.addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; on = e.target.closest(".k-mu-mini") ? "mini" : e.target.closest(".k-mu-np .hd, .k-mu-top") ? "top" : null; }, { passive: true });
        root.addEventListener("touchmove", (e) => { if (y0 == null || !on) return; const d = e.touches[0].clientY - y0; drag(on === "top" ? Math.max(0, d) : d); }, { passive: true });
        const end = (e) => { if (y0 == null || !on) return; const dy = (e.changedTouches?.[0]?.clientY ?? y0) - y0; y0 = null; cancelAnimationFrame(raf); raf = 0;
          const act = on === "mini" && dy < -28 ? "grow" : on === "mini" && dy > 36 ? "tuck" : on === "top" && dy > 44 ? "slim" : "back";
          parent.postMessage({ ctView: ID, musicDrag: "end", act }, "*");
          if (on === "mini" && dy < -28) unfold(); else if (on === "mini" && dy > 36) tuck(); else if (on === "top" && dy > 44) slimDown(); };
        root.addEventListener("touchend", end, { passive: true }); root.addEventListener("touchcancel", end, { passive: true }); }
      // One screen: the player takes the view's height budget minus what sits above/below it; lists scroll inside.
      const fitH = () => { const max = window.__VIEW_MAX || 640, top = root.getBoundingClientRect().top + scrollY; let below = 0; for (let n = root.nextElementSibling; n; n = n.nextElementSibling) if (!/^(SCRIPT|STYLE)$/.test(n.tagName) && getComputedStyle(n).position !== "fixed") below += n.getBoundingClientRect().height + 10;
        root.style.setProperty("--mu-h", `${Math.max(380, Math.min(opts.maxH || 760, max - top - below - 14))}px`); };
      fitH(); setTimeout(fitH, 0); addEventListener("load", fitH); addEventListener("resize", fitH);
      show(opts.tab === "upload" ? "upload" : "play");
      opts.q ? search() : home();
      // kit.music({ queue: [{ id, title, artist, art, duration }], label: "Hype" }): play a picked list (e.g. songs found by mood).
      if (Array.isArray(opts.queue) && opts.queue.length && window.__VIEW_LIVE !== false) { setQueue(opts.queue.filter((x) => x && x.id).map(tidy), !!opts.shuffle, String(opts.label || "")); go(0).then(() => { if (!root.classList.contains("compact")) openNp(true); }); }
      else if ((opts.play != null || opts.shuffle) && window.__VIEW_LIVE !== false) runQuick(typeof opts.play === "string" ? opts.play : typeof opts.shuffle === "string" ? opts.shuffle : "", !!opts.shuffle);
      return root;
    },
    open(items, url) { // tap buttons that open a page (owner, Dec 28: buttons, never links to copy). items: [[label, url], …] or (label, url)
      const list = (typeof items === "string" ? [[items, url]] : items).filter((x) => Array.isArray(x) && x[1]);
      const box = add(`<div class="k-ask k-open">${list.map(([l, u]) => `<button data-u="${esc(u)}">${esc(l)} ↗</button>`).join("")}</div>`);
      box.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; parent.postMessage({ ctView: ID, open: b.dataset.u }, "*"); b.classList.add("sent"); }); return box; },
    ask(options) { const box = add(`<div class="k-ask">${options.map((o) => `<button>${esc(o)}</button>`).join("")}</div>`); box.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; parent.postMessage({ ctView: ID, ask: b.textContent }, "*"); b.classList.add("sent"); }); return box; },
    /** decode an element's text in (scramble → settle), the chat's signature motion */
    decode(el) {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return; const G = "abcdefghijkmnopqrstuvwxyz#%&*+=?<>/", tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ns = []; while (tw.nextNode()) ns.push(tw.currentNode);
      const orig = ns.map((n) => n.data), N = orig.reduce((a, d) => a + d.length, 0), t0 = performance.now();
      const step = (now) => { const typed = ((now - t0) / 1000) * 300, clear = Math.max(0, ((now - t0 - 150) / 1000) * 240); let g = 0;
        ns.forEach((n, j) => { let o = ""; for (const ch of orig[j]) { o += /\s/.test(ch) || g < clear ? ch : G[(g * 7 + (g >= typed ? 0 : (now / 60) | 0)) % G.length]; g++; } n.data = o; });
        if (clear < N + 2) requestAnimationFrame(step); else ns.forEach((n, j) => (n.data = orig[j])); };
      requestAnimationFrame(step);
    },
    /** the master view: one screen of tiles; tap a tile to open its full piece, hold to peek, release to put it back.
     *  board([{title:"OnePay", value:"stopped", tone:"bad", spark:[…] | ring:0.72 | bar:0.4, span:2, peek: () => kit.rows(…)}])
     *  Tiles size themselves so the whole board fits the screen; extras fold into a "+N" tile. */
    board(tiles, opts = {}) {
      const box = add(`<div class="k-board"></div>`), gap = 6;
      const columns = () => opts.cols || (innerWidth < 430 ? 3 : innerWidth < 720 ? 4 : 6), minH = opts.minH || 74;
      let cols = columns();
      const cells = (list) => list.reduce((a, t) => a + Math.min(cols, t.span || 1), 0);
      let shown = tiles.slice(), rest = [];
      // A mini visual must mean something (owner, Dec 27): a ring/bar needs a target the reader can see ("3 of 4", "37/100", "62%", or of:"…"),
      // a spark needs 3+ real readings that actually move, dots need 2+. Otherwise the tile shows its value alone instead of a decoration.
      const hasTarget = (t) => t.of != null || /\d\s*(?:\/|of)\s*\$?\d|\d\s*%/i.test(String(t.value ?? ""));
      const realVals = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);
      const mini = (t) => {
        if (t.spark) { const v = realVals(t.spark); if (v.length < 3 || Math.max(...v) === Math.min(...v)) return ""; t = { ...t, spark: v }; }
        if ((t.bar != null || t.ring != null) && (!hasTarget(t) || !Number.isFinite(+(t.bar ?? t.ring)))) return "";
        if (t.dots && realVals(t.dots).length < 2) return "";
        if (t.spark) { const v = t.spark, mn = Math.min(...v), mx = Math.max(...v), pts = v.map((x, i) => `${(i / Math.max(1, v.length - 1)) * 100},${20 - ((x - mn) / (mx - mn || 1)) * 20}`).join(" "); return `<span class="k-mini"><svg viewBox="0 -2 100 24" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="var(--aur1)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg></span>`; }
        if (t.bar != null) return `<span class="k-mini" style="height:6px"><span class="k-bar" style="display:block"><i style="width:${Math.round(Math.max(0, Math.min(1, t.bar)) * 100)}%"></i></span></span>`;
        if (t.ring != null) { const f = Math.max(0, Math.min(1, t.ring)); return `<span class="k-mini" style="position:absolute;right:9px;bottom:9px;width:26px;height:26px"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" fill="none" stroke="var(--soft)" stroke-width="5"/><circle cx="18" cy="18" r="14" fill="none" stroke="var(--aur1)" stroke-width="5" stroke-linecap="round" pathLength="1" stroke-dasharray="${f} 1" transform="rotate(-90 18 18)"/></svg></span>`; }
        if (t.dots) return `<span class="k-mini" style="display:flex;gap:3px;align-items:flex-end">${t.dots.map((d) => `<i style="flex:1;height:${Math.max(3, d * 100)}%;border-radius:2px;background:${d ? "var(--aur1)" : "var(--soft)"}"></i>`).join("")}</span>`;
        return "";
      };
      const tileHtml = (t, i) => `<div class="k-tile" data-i="${i}" data-tone="${t.tone || ""}" style="grid-column:span ${Math.min(cols, t.span || 1)};animation-delay:${i * 35}ms"><span>${esc(t.title)}</span><b>${esc(t.value ?? "")}</b>${mini(t)}</div>`;
      // Size to the room actually left once laid out: the view's height budget minus what sits above and below the board.
      const fit = () => {
        if (panel || !hasLayout()) return; // a tile is open or the exchange is folded: wait for layout
        cols = columns();
        const sheet = box.closest(".k-sheet-body, .k-tile-open"), top = box.getBoundingClientRect().top;
        const below = sheet ? 8 : Math.max(0, document.documentElement.scrollHeight - box.getBoundingClientRect().bottom - 4);
        const avail = opts.all ? 1e5 : Math.max(200, sheet ? sheet.getBoundingClientRect().bottom - top - 12 : (window.__VIEW_MAX || 640) - top - below);
        const maxRows = Math.max(1, Math.floor((avail + gap) / (minH + gap)));
        shown = tiles.slice(); if (Math.ceil(cells(shown) / cols) > maxRows) while (shown.length && Math.ceil((cells(shown) + 1) / cols) > maxRows) shown.pop();
        rest = tiles.slice(shown.length);
        const rows = Math.ceil((cells(shown) + (rest.length ? 1 : 0)) / cols), h = Math.max(minH, Math.min(opts.maxH || 132, Math.floor((avail - gap * (rows - 1)) / rows)));
        box.style.gridTemplateColumns = `repeat(${cols},1fr)`; box.style.setProperty("--th", `${opts.all ? minH : h}px`);
        const sig = `${cols}|${shown.length}|${rest.length}`; if (sig === laid) return; // same tiles: only the height changed, so nothing re-pops
        if (laid) box.classList.add("k-settled"); laid = sig;
        box.innerHTML = shown.map(tileHtml).join("") + (rest.length ? `<div class="k-tile more" data-more="1"><b>+${rest.length}</b><span>more</span></div>` : "");
      };
      let laid = "";
      let panel = null, openEl = null;
      box.style.gridTemplateColumns = `repeat(${cols},1fr)`; box.style.setProperty("--th", `${minH}px`);
      box.innerHTML = tiles.map(tileHtml).join(""); laid = `${cols}|${tiles.length}|0`;
      requestAnimationFrame(() => requestAnimationFrame(fit)); addEventListener("load", fit); let rz, lw = innerWidth; addEventListener("resize", () => { if (innerWidth === lw) return; lw = innerWidth; clearTimeout(rz); rz = setTimeout(fit, 120); }); // height changes are the frame growing to fit us
      let bw = 0; new ResizeObserver(([e]) => { const w = e.contentRect.width; if (w <= 0 || w === bw) return; bw = w; requestAnimationFrame(fit); }).observe(box);
      // Tap a tile: it lights up and its detail unfolds right under its row, as tall as the detail and no taller; the rows below glide down.
      const close = (el = openEl) => {
        if (!panel || el !== openEl) return; const p = panel; panel = null; openEl = null;
        el.classList.remove("on"); box.classList.remove("has-open");
        p.style.height = p.offsetHeight + "px"; void p.offsetHeight; p.classList.remove("open"); p.style.height = "0px";
        setTimeout(() => { p.remove(); if (!panel) fit(); }, 440);
      };
      const open = (t, el) => {
        if (openEl === el) return close(el);
        if (panel) close();
        let end = el; for (let n = el.nextElementSibling; n && n.classList.contains("k-tile") && n.offsetTop === el.offsetTop; n = n.nextElementSibling) end = n;
        const p = document.createElement("div"); p.className = "k-tile-open"; p.innerHTML = `<div class="k-tile-in"></div>`;
        p.style.setProperty("--cx", `${el.offsetLeft - box.offsetLeft + el.offsetWidth / 2}px`); end.after(p);
        const inner = p.firstElementChild, prev = mount; mount = inner;
        try { t.peek ? t.peek() : kit.note(`${t.title}: ${t.value ?? ""}`); } finally { mount = prev; }
        panel = p; openEl = el; el.classList.add("on"); box.classList.add("has-open");
        requestAnimationFrame(() => { p.classList.add("open"); p.style.height = inner.scrollHeight + "px"; });
        p.addEventListener("transitionend", (e) => { if (e.target === p && e.propertyName === "height" && p.classList.contains("open")) p.style.height = "auto"; });
        return () => close(el);
      };
      const moreTile = { title: "More", peek: () => kit.board(rest, { cols: Math.min(cols, 3), all: true }) };
      let holdT = 0, peekClose = null, held = false;
      box.addEventListener("pointerdown", (e) => { const el = e.target.closest(".k-tile"); if (!el || el.parentNode !== box || el === openEl) return; held = false; clearTimeout(holdT);
        holdT = setTimeout(() => { held = true; ux("peek", el.dataset.more ? -1 : +el.dataset.i); peekClose = open(el.dataset.more ? moreTile : shown[+el.dataset.i], el); }, 320); });
      addEventListener("pointerup", () => { clearTimeout(holdT); if (held && peekClose) { peekClose(); peekClose = null; } });
      box.addEventListener("click", (e) => { const el = e.target.closest(".k-tile"); if (el && el.parentNode !== box) return; if (!el || held) { held = false; return; } open(el.dataset.more ? moreTile : shown[+el.dataset.i], el); });
      return box;
    },
    /** the info guide — optional extras only ("Can know") behind a small (i) at the very end of the view; needed info belongs on the surface. It never adds height:
     *  the layers open in a sheet inside the view. know({ "Can know": [...] })
     *  Items: "**Label:** text" strings (inline `code` ok) or {code:"…"} for a copyable block. */
    know(layers) {
      const names = Object.keys(layers).filter((k) => layers[k]?.length); if (!names.length) return null;
      const fmtI = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
      const item = (x, i) => typeof x === "object" && x.code != null
        ? `<div class="k-item" style="transition-delay:${i * 45}ms"><pre class="k-code">${esc(x.code)}<button class="k-copy">Copy</button></pre></div>`
        : `<div class="k-item" style="transition-delay:${i * 45}ms"><span>${fmtI(x)}</span></div>`;
      const row = add(`<div class="k-info-row"><button class="k-info" aria-label="More about this">i</button></div>`), btn = row.firstElementChild;
      const build = (body) => {
        body.insertAdjacentHTML("beforeend", `<div class="k-depth" style="margin:0"><span class="k-knob"></span>${names.map((n, i) => `<button class="${i ? "" : "on"}" data-d="${i}">${esc(n.replace(/ know$/i, ""))}<em>${layers[n].length}</em></button>`).join("")}</div><div class="k-layers open"><div></div></div>`);
        const bar = body.querySelector(".k-depth"), knob = bar.querySelector(".k-knob"), inner = body.querySelector(".k-layers > div");
        const place = () => { const b = bar.querySelector("button.on"); knob.style.width = b.offsetWidth + "px"; knob.style.transform = `translateX(${b.offsetLeft - 4}px)`; };
        const show = (d) => { bar.querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.d === d)); place(); const w = inner.parentNode; w.classList.remove("open"); inner.innerHTML = `<div class="k-layer" style="padding:0 2px">${layers[names[d]].map(item).join("")}</div>`; void w.offsetWidth; requestAnimationFrame(() => w.classList.add("open")); };
        bar.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(+b.dataset.d); });
        inner.addEventListener("click", (e) => { const c = e.target.closest(".k-copy"); if (!c) return; parent.postMessage({ ctView: ID, copy: c.parentNode.firstChild.textContent }, "*"); c.textContent = "Copied"; c.classList.add("done"); setTimeout(() => { c.textContent = "Copy"; c.classList.remove("done"); }, 1400); });
        show(0); requestAnimationFrame(place);
      };
      // The detail opens in place (the view grows to fit), never as a fixed overlay: a sheet can't escape the frame it lives in.
      let panel = null;
      btn.addEventListener("click", () => {
        if (panel) { const p = panel; panel = null; btn.classList.remove("on"); p.classList.remove("open"); setTimeout(() => p.remove(), 320); return; }
        panel = document.createElement("div"); panel.className = "k-know-inline"; row.after(panel); build(panel); btn.classList.add("on");
        requestAnimationFrame(() => panel.classList.add("open"));
      });
      return row;
    },
    /** escape hatch: append raw html (already trusted, written by the assistant) */
    html(h) { return add(h); },
  };
  // Which kit pieces this view used (reported with the render; later first uses one at a time).
  const UX_SKIP = new Set(["esc", "num", "fnum", "device", "visible"]);
  window.kit = new Proxy(kit, { get(o, k) { const v = o[k];
    if (typeof v === "function" && typeof k === "string" && !UX_SKIP.has(k) && !uxUsed.has(k) && uxUsed.size < 40) { uxUsed.add(k); if (uxRendered) ux("use", k); }
    return v; } });
  // The fingertip, inside views too: if you just watch, it presents what's tucked away — deeper layers, other tabs,
  // row details, the "before" side — one at a time, long enough to read, then puts each back. Touch anything and it stops.
  let touched = false; addEventListener("pointerdown", (e) => { if (e.isTrusted) touched = true; }, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), readMs = (el) => Math.max(1800, Math.min(6500, 900 + (el?.textContent || "").length * 45));
  const hand = () => { let h = document.querySelector(".k-hand"); if (!h) { h = document.createElement("span"); h.className = "k-hand"; document.body.append(h); } return h; };
  async function press(el) {
    const r = el.getBoundingClientRect(), x = r.left + Math.min(r.width * 0.3, 40), y = r.top + Math.min(r.height / 2, 20), h = hand();
    h.style.transform = `translate(${x}px,${y}px)`; h.classList.add("on"); await wait(480); if (touched) return false;
    const rp = document.createElement("span"); rp.className = "k-ripple"; rp.style.left = x + "px"; rp.style.top = y + "px"; document.body.append(rp); setTimeout(() => rp.remove(), 700);
    h.classList.add("press"); await wait(180); h.classList.remove("press"); uxAuto = true; try { el.click(); } finally { uxAuto = false; } return true;
  }
  async function present() {
    await wait(3200); if (!window.__VIEW_HAND || touched || matchMedia("(prefers-reduced-motion: reduce)").matches) return; // off unless turned on in chat Settings
    const plan = [];
    const rank = (t) => ({ bad: 0, warn: 1 })[t.dataset.tone] ?? 2;
    [...document.querySelectorAll(".k-board > .k-tile:not(.more)")].sort((a, b) => rank(a) - rank(b)).forEach((t) => plan.push({ el: t, back: t, readSel: () => document.querySelector(".k-tile-open") }));
    document.querySelectorAll(".k-row .k-detail").forEach((d) => { const r = d.closest(".k-row"); if (r.querySelector('.k-dot[data-tone="bad"],.k-dot[data-tone="warn"]')) plan.push({ el: r, back: r, read: d }); });
    document.querySelectorAll(".k-tabs:not(.k-cmp .k-tabs)").forEach((t) => { const bs = [...t.querySelectorAll("button")]; bs.slice(1).forEach((b, i, arr) => plan.push({ el: b, back: i === arr.length - 1 ? bs[0] : null, readSel: () => t.parentNode.lastElementChild })); });
    document.querySelectorAll(".k-cmp").forEach((c) => plan.push({ el: c.querySelector('[data-s="a"]'), back: c.querySelector('[data-s="b"]'), read: c }));

    for (const st of plan) {
      if (touched) break;
      if (!(await press(st.el))) break;
      await wait(readMs(st.read || st.readSel?.()));
      if (touched) break;
      const back = st.back || st.backSel?.(); if (back) await press(back);
      await wait(600);
    }
    const info = document.querySelector(".k-info");
    if (info && !touched) { const r = info.getBoundingClientRect(), h = hand(); h.style.transform = `translate(${r.left + r.width / 2}px,${r.top + r.height / 2}px)`; h.classList.add("on"); info.animate([{ scale: "1" }, { scale: "1.25" }, { scale: "1" }], { duration: 700, easing: "cubic-bezier(.34,1.56,.64,1)" }); await wait(1400); }
    hand().classList.remove("on");
  }
  addEventListener("load", present);
  // Device sound prefs (saved on the laptop by kit.settings)
  setTimeout(() => kit.store("kit-prefs").get().then((d) => { const p = d?.sound; if (p) { kit.sfx.setVolume(p.volume ?? 0.8); kit.sfx.muted = !!p.muted; } }).catch(() => {}), 0);
  // Fit one screen: if a non-board view runs taller than the room it has, later pieces fold into "More" (in order).
  let fitted = false;
  const fitView = () => {
    const max = window.__VIEW_MAX; if (fitted || !max || document.querySelector(".k-board, .k-fold, .k-viz, .k-mu")) return;
    const H = () => Math.ceil(document.body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(document.body).marginBottom || 0)); if (H() <= max + 4) return;
    const info = document.querySelector(".k-info-row");
    const pieces = [...document.body.children].filter((n) => n !== info && !/^(SCRIPT|STYLE|TEMPLATE)$/.test(n.tagName) && !["fixed", "absolute"].includes(getComputedStyle(n).position) && !n.matches(".k-title"));
    if (pieces.length < 2) return;
    fitted = true;
    const fold = document.createElement("details"); fold.className = "k-fold";
    const sum = document.createElement("summary"), box = document.createElement("div"); box.className = "k-fold-body";
    fold.append(sum, box); info ? info.before(fold) : document.body.append(fold);
    for (let k = pieces.length - 1; k >= 1 && H() > max + 4; k--) box.prepend(pieces[k]);
    if (!box.children.length) { fold.remove(); return; }
    const names = [...box.children].map((n) => (n.querySelector("h3")?.textContent || n.querySelector("b, span, p")?.textContent || "").trim()).filter(Boolean).slice(0, 2);
    sum.innerHTML = `<span>More</span><em>${esc(names.join(" · ").slice(0, 60))}</em><b>${box.children.length}</b>`;
  };
  setTimeout(fitView, 0); addEventListener("load", fitView);
  // Grow the chat bubble to fit the view.
  let last = 0; const report = () => { if (!hasLayout()) return; fitView(); uxRender(); const h = Math.ceil(document.body.getBoundingClientRect().height); if (Math.abs(h - last) > 2) { last = h; parent.postMessage({ ctView: ID, h }, "*"); } };
  const watch = () => { let queued = false; new ResizeObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; report(); }); }).observe(document.body); report(); }; document.body ? watch() : addEventListener("DOMContentLoaded", watch); addEventListener("load", report); setTimeout(report, 50); setTimeout(report, 600);
  addEventListener("error", (e) => { const d = document.createElement("div"); d.className = "k-card"; d.style.color = "var(--tone-bad)"; d.textContent = "View error: " + e.message; document.body.append(d); });
}
