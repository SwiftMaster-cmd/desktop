// The view kit: a self-contained toolkit preloaded into every sandboxed `view` block in the Claude chat.
// It must not reference anything outside this function — it is serialized with toString() into the iframe.
// Add a piece here whenever a view needed something new, so later views can just call it.
export function kitMain() {
  const ID = window.__VIEW_ID;
  const css = `
  *{box-sizing:border-box}html,body{margin:0;overflow:hidden;background:transparent;color:var(--text);font:14px/1.45 system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
  body{padding:2px 1px 6px;display:grid;gap:10px}
  .k-title{margin:0;font-size:17px;font-weight:750;letter-spacing:-.01em;background:linear-gradient(90deg,var(--text),var(--aur1),var(--aur2),var(--aur3),var(--text));background-size:300% 100%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:k-aur 10s ease-in-out infinite alternate}
  .k-sub{margin:-6px 0 0;color:var(--muted);font-size:12.5px}
  .k-card{position:relative;background:var(--tile);border-radius:16px;padding:10px 12px;box-shadow:0 1px 2px #0000001a;animation:k-in .55s cubic-bezier(.22,1,.36,1) both}
  .k-card h3{margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
  .k-glow{border:1px solid transparent;background:linear-gradient(var(--tile),var(--tile)) padding-box,conic-gradient(from var(--r,0deg),var(--aur1),var(--aur2),var(--aur3),var(--aur4),var(--aur1)) border-box;animation:k-in .55s both,k-spin 7s linear infinite}
  .k-stats{display:grid;grid-template-columns:repeat(var(--c,2),minmax(0,1fr));gap:6px}@media(min-width:640px){.k-stats{grid-template-columns:repeat(var(--cw,var(--c,2)),minmax(0,1fr))}}.k-stats[data-n='3'] .k-stat b{font-size:clamp(15px,4.8vw,20px)}.k-stat b,.k-stat span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-stat span{display:block}
  .k-stat{background:var(--tile);border-radius:14px;padding:9px 11px;animation:k-in .5s cubic-bezier(.34,1.4,.64,1) both}
  .k-stat b{display:block;font-size:20px;font-weight:750;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
  .k-stat span{font-size:11.5px;color:var(--muted)}
  .k-stat[data-tone=ok] b{color:#3fbf7f}.k-stat[data-tone=warn] b{color:#f0a030}.k-stat[data-tone=bad] b{color:#ff6b5f}
  .k-row{display:grid;grid-template-columns:auto 1fr auto;gap:10px;align-items:center;padding:8px 10px;border-radius:11px;background:var(--soft);animation:k-rise .4s both;cursor:pointer}
  .k-row+.k-row{margin-top:4px}.k-row p{margin:0;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .k-row.open p{white-space:normal}.k-row small{color:var(--muted);font-size:11.5px;font-variant-numeric:tabular-nums}
  .k-row .k-detail{display:none;grid-column:1/-1;color:var(--muted);font-size:12.5px}.k-row.open .k-detail{display:block}
  .k-dot{width:9px;height:9px;border-radius:50%;background:var(--muted)}
  .k-dot[data-tone=ok]{background:#3fbf7f}.k-dot[data-tone=warn]{background:#f0a030}.k-dot[data-tone=bad]{background:#ff6b5f;box-shadow:0 0 0 0 #ff6b5f;animation:k-ping 1.6s infinite}
  .k-group{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:10px 2px 4px}
  .k-chips{display:flex;flex-wrap:wrap;gap:6px}.k-chip{padding:5px 11px;border-radius:999px;background:var(--soft);font-size:12.5px;font-weight:600;cursor:pointer;border:0;color:var(--text);transition:transform .2s}
  .k-chip.on{background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 40%,var(--soft)),color-mix(in srgb,var(--aur2) 35%,var(--soft)))}.k-chip:active{transform:scale(.94)}
  .k-tabs{display:flex;gap:4px;padding:3px;border-radius:12px;background:var(--soft);margin-bottom:8px}
  .k-tabs button{flex:1;border:0;background:none;color:var(--muted);font:650 12.5px system-ui;padding:7px;border-radius:9px;cursor:pointer}
  .k-tabs button.on{color:var(--text);background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 22%,var(--tile)),color-mix(in srgb,var(--aur2) 18%,var(--tile)));box-shadow:0 1px 3px #0000002a}
  .k-bar{height:7px;border-radius:9px;background:var(--soft);overflow:hidden}.k-bar i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--aur1),var(--aur2),var(--aur3));animation:k-fill 1s cubic-bezier(.22,1,.36,1) both}
  table.k-table{width:100%;border-collapse:collapse;font-size:13px}.k-table th{text-align:left;font-size:11px;color:var(--muted);font-weight:700;padding:6px 8px;cursor:pointer;user-select:none;letter-spacing:.04em;text-transform:uppercase}
  .k-table td{padding:7px 8px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}.k-table tr{animation:k-rise .35s both}
  .k-search{width:100%;border:0;border-radius:11px;background:var(--soft);color:var(--text);font:14px system-ui;padding:9px 12px;outline:none;margin-bottom:6px}
  svg.k-svg{display:block;width:100%;height:auto;max-height:280px;overflow:visible}
  .k-axis{font:500 9px system-ui;fill:var(--muted)}.k-val{font:700 9.5px system-ui;fill:var(--text)}
  .k-grid{stroke:color-mix(in srgb,var(--muted) 18%,transparent)}.k-base{stroke:color-mix(in srgb,var(--muted) 45%,transparent)}
  .k-barm{transform-box:fill-box;transform-origin:50% 100%;animation:k-grow .7s cubic-bezier(.34,1.3,.64,1) both;cursor:pointer;transition:opacity .2s}
  .k-line{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;animation:k-draw 1.1s cubic-bezier(.45,.05,.3,1) both}
  .k-has-on .k-barm:not(.on),.k-has-on .k-slice:not(.on){opacity:.4}
  .k-slice{transform-origin:90px 90px;animation:k-slice .7s cubic-bezier(.34,1.3,.64,1) both;cursor:pointer}
  .k-fold{border-radius:14px;background:var(--tile);margin-top:6px}.k-fold>summary{list-style:none;display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:pointer;font-size:13px;font-weight:650}.k-fold>summary::-webkit-details-marker{display:none}.k-fold>summary em{flex:1;min-width:0;font-style:normal;font-weight:500;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-fold>summary b{font-size:11px;color:var(--muted);background:var(--soft);border-radius:9px;padding:1px 7px}.k-fold[open]>summary{border-bottom:1px solid var(--soft)}.k-fold-body{display:grid;gap:8px;padding:8px}.k-hbars{display:grid;gap:7px}.k-hbar{display:grid;grid-template-columns:1fr auto;gap:3px 10px;font-size:12.5px;cursor:pointer;animation:k-rise .4s both}.k-hbar span{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-hbar b{font-variant-numeric:tabular-nums}.k-hbar i{grid-column:1/-1;height:7px;border-radius:9px;background:var(--soft);overflow:hidden}.k-hbar s{display:block;height:100%;border-radius:inherit;background:var(--s1);transform-origin:left;animation:k-fill 1s cubic-bezier(.22,1,.36,1) both}
  .k-legend{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--muted);margin:2px 0 6px}.k-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
  .k-tip{position:fixed;z-index:9;padding:5px 9px;border-radius:9px;background:var(--text);color:var(--canvas);font:600 12px system-ui;pointer-events:none;transform:translate(-50%,-120%);white-space:nowrap;animation:k-in .2s both}
  .k-node rect{fill:var(--soft);stroke:color-mix(in srgb,var(--aur1) 50%,transparent)}.k-node text{font:600 11px system-ui;fill:var(--text)}
  .k-edge{fill:none;stroke:color-mix(in srgb,var(--muted) 70%,transparent);stroke-width:1.5;stroke-dasharray:1;animation:k-draw .8s ease-out both}
  @property --r{syntax:"<angle>";inherits:false;initial-value:0deg}
  @keyframes k-spin{to{--r:360deg}}@keyframes k-aur{from{background-position:100% 0}to{background-position:0 0}}
  @keyframes k-in{from{opacity:0;filter:blur(6px);transform:translateY(6px) scale(.97)}}@keyframes k-rise{from{opacity:0;transform:translateY(6px)}}
  @keyframes k-grow{from{transform:scaleY(0)}}@keyframes k-draw{from{stroke-dashoffset:1}}@keyframes k-fill{from{width:0}}
  @keyframes k-slice{from{opacity:0;transform:scale(.6) rotate(-30deg)}}@keyframes k-ping{70%{box-shadow:0 0 0 7px transparent}100%{box-shadow:0 0 0 0 transparent}}

  .k-know{position:relative;border-radius:18px;background:var(--tile);overflow:hidden;animation:k-in .55s .1s both}
  .k-depth{position:relative;display:flex;gap:2px;padding:4px;margin:8px;border-radius:13px;background:var(--soft)}
  .k-depth button{position:relative;z-index:1;flex:1;display:flex;align-items:center;justify-content:center;gap:6px;border:0;background:none;color:var(--muted);font:650 12.5px system-ui;padding:8px 6px;border-radius:10px;cursor:pointer;transition:color .3s}
  .k-depth button.on{color:var(--text)}.k-depth button em{font-style:normal;font-size:10.5px;min-width:18px;padding:1px 6px;border-radius:9px;background:color-mix(in srgb,var(--muted) 18%,transparent)}
  .k-depth .k-knob{position:absolute;z-index:0;top:4px;bottom:4px;left:4px;border-radius:10px;background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 26%,var(--tile)),color-mix(in srgb,var(--aur2) 20%,var(--tile)) 60%,color-mix(in srgb,var(--aur3) 16%,var(--tile)));box-shadow:0 1px 3px #0000002a,0 0 16px -6px var(--aur-glow);transition:transform .5s cubic-bezier(.34,1.4,.64,1),width .5s cubic-bezier(.34,1.4,.64,1)}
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
  .k-item code{padding:1px 5px;border-radius:5px;background:var(--soft)}
  .k-code{position:relative;display:block;flex:1;margin:0;padding:8px 10px;border-radius:10px;background:var(--soft);white-space:pre-wrap;word-break:break-word}
  .k-copy{position:absolute;top:5px;right:5px;border:0;border-radius:7px;background:var(--tile);color:var(--muted);font:600 10.5px system-ui;padding:3px 7px;cursor:pointer}
  .k-copy.done{color:#3fbf7f}
  @keyframes k-hint{50%{background:color-mix(in srgb,var(--aur2) 45%,transparent);color:var(--text)}}

  .k-checks{min-width:0}.k-ck-sum{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;max-width:100%;padding:3px 10px 3px 3px;border-radius:999px;background:var(--soft);cursor:pointer;font-size:12px;color:var(--muted)}.k-ck-sum:active{transform:scale(.97)}.k-ck-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.k-ck-text b{color:var(--text);font-weight:650}.k-ck-text i{font-style:normal}.k-cdots{display:flex;flex:none}.k-cdot{flex:none;display:block;margin-left:-4px;border-radius:50%;box-shadow:0 0 0 2px var(--soft)}.k-cdot:first-child{margin-left:0}.k-cdot .k-ico{width:16px;height:16px;font-size:9px}.k-ck-list{display:none;flex-wrap:wrap;gap:6px;margin-top:6px}.k-checks.open .k-ck-list{display:flex}.k-checks.open .k-ck-sum{background:none;padding-left:0}.k-checks:has(+.k-info-row){padding-right:36px}.k-checks+.k-info-row{margin-top:-25px}.k-ck{display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 5px;border-radius:999px;background:var(--soft);font-size:12.5px;font-weight:650;animation:k-in .4s cubic-bezier(.34,1.56,.64,1) both;white-space:nowrap}
  .k-ck b{color:var(--muted);font-weight:700}.k-ico{width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font:800 10px system-ui;color:#fff;background:var(--muted)}
  [data-tone=ok]>.k-ico{background:#2f9d63}[data-tone=warn]>.k-ico{background:#d08a18}[data-tone=bad]>.k-ico{background:#d4382c}
  [data-tone=wait]>.k-ico{background:none;border:2px solid var(--muted);border-top-color:transparent;animation:k-spinr 1s linear infinite}
  @keyframes k-spinr{to{transform:rotate(360deg)}}
  .k-cmp-row{display:grid;padding:8px 2px;border-top:1px solid var(--line);font-size:13.5px}.k-cmp-row:first-of-type{border-top:0}
  .k-cmp-row span{grid-area:1/1;transition:opacity .35s,filter .35s,transform .45s cubic-bezier(.34,1.4,.64,1)}
  .k-cmp.b .k-a,.k-cmp.a .k-b{opacity:0;filter:blur(5px);transform:translateY(4px)}.k-a{color:var(--muted)}
  .k-calc-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;border-top:1px solid var(--line);font-size:13.5px}.k-calc-row:first-of-type{border-top:0}
  .k-calc-row input{width:8ch;border:0;border-radius:9px;background:var(--soft);color:var(--text);font:650 14px system-ui;text-align:right;padding:6px 9px;outline:none;font-variant-numeric:tabular-nums}
  .k-calc-row output{font-size:17px;font-weight:750;font-variant-numeric:tabular-nums;color:var(--aur1)}.k-calc-row output.bump{animation:k-bump .4s cubic-bezier(.34,1.56,.64,1)}
  @keyframes k-bump{40%{transform:scale(1.15)}}
  .k-people{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px}
  .k-person{display:flex;gap:9px;align-items:flex-start;padding:8px;border-radius:13px;background:var(--soft);animation:k-in .45s both;cursor:pointer}
  .k-av{flex:none;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font:700 11.5px system-ui;background:hsl(var(--h) 35% 30%);color:hsl(var(--h) 70% 85%);box-shadow:0 0 12px -3px hsl(var(--h) 80% 60% / .5)}
  .k-person b{display:block;font-size:13px}.k-person small{color:var(--muted);font-size:11.5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.k-person.open small{-webkit-line-clamp:unset}
  .k-person[data-tone=warn] .k-av{outline:2px solid #d08a18}
  .k-steps{counter-reset:k;display:grid;gap:6px}.k-step{counter-increment:k;display:flex;gap:10px;align-items:flex-start;font-size:13.5px;animation:k-rise .4s both}
  .k-step::before{content:counter(k);flex:none;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font:750 11px system-ui;color:var(--canvas);background:linear-gradient(135deg,var(--aur1),var(--aur2))}
  .k-todo{display:flex;gap:10px;align-items:center;padding:7px 2px;font-size:13.5px;cursor:pointer;border-top:1px solid var(--line)}.k-todo:first-of-type{border-top:0}
  .k-box{flex:none;width:20px;height:20px;border-radius:7px;border:2px solid color-mix(in srgb,var(--muted) 60%,transparent);display:grid;place-items:center;transition:all .3s cubic-bezier(.34,1.56,.64,1)}
  .k-todo.done .k-box{background:linear-gradient(135deg,var(--aur1),var(--aur2));border-color:transparent;transform:scale(1.08)}.k-todo.done .k-box::after{content:"✓";color:#fff;font:800 11px system-ui}
  .k-todo.done span{color:var(--muted);text-decoration:line-through}
  .k-note{display:flex;gap:10px;padding:10px 12px;border-radius:14px;font-size:13.5px;background:color-mix(in srgb,var(--aur1) 10%,var(--tile));animation:k-in .5s both}
  .k-note[data-tone=warn]{background:color-mix(in srgb,#d08a18 14%,var(--tile))}.k-note[data-tone=bad]{background:color-mix(in srgb,#d4382c 14%,var(--tile))}.k-note[data-tone=ok]{background:color-mix(in srgb,#2f9d63 14%,var(--tile))}
  .k-note>.k-ico{flex:none;margin-top:1px}
  .k-quote{margin:0;padding:6px 0 6px 14px;border-left:3px solid;border-image:linear-gradient(var(--aur1),var(--aur2)) 1;font-size:15px;font-style:italic;color:var(--text)}
  .k-quote cite{display:block;margin-top:4px;font-size:12px;font-style:normal;color:var(--muted)}
  .k-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:10px;align-items:start}
  .k-gauge{display:flex;align-items:center;gap:14px}.k-gauge svg{width:92px;flex:none}
  .k-ring-bg{fill:none;stroke:var(--soft);stroke-width:9}.k-ring{fill:none;stroke-width:9;stroke-linecap:round;stroke-dasharray:1;transform:rotate(-90deg);transform-origin:50% 50%;animation:k-draw 1.2s cubic-bezier(.22,1,.36,1) both}
  .k-heat{display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,16px);grid-auto-columns:16px;gap:3px}.k-heat i{border-radius:4px;background:var(--soft);animation:k-in .3s both;cursor:pointer}
  .k-heat-wrap{display:grid;grid-template-columns:auto 1fr;gap:6px;align-items:start}.k-heat-days{display:grid;grid-template-rows:repeat(7,16px);gap:3px;font-size:9px;line-height:16px;color:var(--muted)}
  .k-ask{display:flex;flex-wrap:wrap;gap:6px}.k-ask button{border:1px solid var(--line);background:var(--tile);color:var(--text);font:650 13px system-ui;padding:8px 14px;border-radius:999px;cursor:pointer;transition:transform .2s cubic-bezier(.34,1.56,.64,1)}
  .k-ask button:active{transform:scale(.94)}.k-ask button.sent{background:linear-gradient(120deg,color-mix(in srgb,var(--aur1) 35%,var(--tile)),color-mix(in srgb,var(--aur2) 30%,var(--tile)))}
  .k-hand{position:fixed;z-index:20;left:0;top:0;width:24px;height:24px;margin:-12px 0 0 -12px;border-radius:50%;pointer-events:none;opacity:0;background:radial-gradient(circle at 40% 35%,#fff 0,color-mix(in srgb,var(--aur1) 85%,#fff) 22%,color-mix(in srgb,var(--aur2) 55%,transparent) 55%,transparent 72%);filter:drop-shadow(0 0 8px var(--aur-glow));transition:transform .45s cubic-bezier(.34,1.3,.64,1),opacity .3s}
  .k-hand.on{opacity:.95}.k-hand.press{scale:.7}
  .k-ripple{position:fixed;z-index:19;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;border:1.5px solid var(--aur1);pointer-events:none;animation:k-rip .7s cubic-bezier(.2,.8,.2,1) forwards}
  @keyframes k-rip{from{opacity:.9;transform:scale(.4)}to{opacity:0;transform:scale(5)}}

  .k-board{display:grid;gap:6px}
  .k-tile{position:relative;display:flex;flex-direction:column;justify-content:space-between;min-width:0;padding:9px 10px;border-radius:15px;background:var(--tile);cursor:pointer;overflow:hidden;animation:k-in .5s cubic-bezier(.34,1.4,.64,1) both;transition:transform .25s cubic-bezier(.34,1.56,.64,1);-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
  .k-tile:active{transform:scale(.96)}
  .k-tile span{font-size:10.5px;font-weight:650;letter-spacing:.03em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .k-tile b{font-size:clamp(14px,4.6vw,21px);font-weight:750;letter-spacing:-.02em;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
  .k-tile[data-tone=ok] b{color:#3fbf7f}.k-tile[data-tone=warn] b{color:#f0a030}.k-tile[data-tone=bad] b{color:#ff6b5f}
  .k-tile[data-tone=bad]::after,.k-tile[data-tone=warn]::after{content:"";position:absolute;top:8px;right:8px;width:7px;height:7px;border-radius:50%;background:currentColor;color:#ff6b5f;box-shadow:0 0 0 0 currentColor;animation:k-ping 1.8s infinite}
  .k-tile[data-tone=warn]::after{color:#f0a030}
  .k-tile .k-mini{display:block;height:22px;margin-top:4px}.k-tile .k-mini svg{display:block;height:100%;width:100%;overflow:visible}
  .k-tile.more{align-items:center;justify-content:center;background:var(--soft)}.k-tile.more b{font-size:16px;color:var(--muted)}
  .k-sheet-back{position:fixed;inset:0;z-index:30;background:color-mix(in srgb,var(--canvas) 55%,transparent);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .3s}
  .k-sheet-back.on{opacity:1}
  .k-sheet{position:fixed;inset:6px 4px;z-index:31;display:flex;flex-direction:column;border-radius:20px;background:var(--canvas);box-shadow:0 20px 50px -12px #000a,0 0 0 1px var(--line);transform-origin:var(--ox,50%) var(--oy,50%);transform:scale(.3);opacity:0;transition:transform .5s cubic-bezier(.34,1.25,.64,1),opacity .25s}
  .k-sheet.on{transform:none;opacity:1}
  .k-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:10px 12px 4px}.k-sheet-head b{font-size:15px}
  .k-sheet-x{width:30px;height:30px;border:0;border-radius:50%;background:var(--soft);color:var(--muted);font:700 15px system-ui;cursor:pointer}
  .k-sheet-body{flex:1;overflow:auto;padding:4px 10px 12px;display:grid;gap:10px;align-content:start;overscroll-behavior:contain}

  .k-info-row{display:flex;justify-content:flex-end;margin-top:-4px}
  .k-info{width:28px;height:28px;border-radius:50%;border:1px solid transparent;cursor:pointer;color:var(--muted);font:italic 700 13px Georgia,serif;background:linear-gradient(var(--tile),var(--tile)) padding-box,conic-gradient(from var(--r,0deg),var(--aur1),var(--aur2),var(--aur3),var(--aur4),var(--aur1)) border-box;animation:k-spin 8s linear infinite;transition:transform .25s cubic-bezier(.34,1.56,.64,1)}
  .k-info:active{transform:scale(.9)}
  @media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  const st = document.createElement("style"); st.textContent = css; document.head.append(st);

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const num = (s) => typeof s === "number" ? s : parseFloat(String(s).replace(/[^\d.-]/g, ""));
  const unit = (s) => { const m = String(s).trim().match(/^([^\d-]*)-?[\d,]*\.?\d+(.*)$/); return m ? [m[1], m[2]] : ["", ""]; };
  const fnum = (v, u = ["", ""]) => { if (!isFinite(v)) return "—"; const a = Math.abs(v), money = /^[$€£]/.test(u[0]); const s = money && Math.round(v) !== v ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : a >= 1000 ? Math.round(v).toLocaleString() : String(Math.round(v * 100) / 100); return u[0] + s + u[1]; };
  const nice = (v) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
  let mount = null; // the kit loads in <head>; until a card redirects it, things go into <body>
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
    const close = () => { back.classList.remove("on"); sh.classList.remove("on"); setTimeout(() => { back.remove(); sh.remove(); }, 450); };
    back.onclick = close; sh.querySelector(".k-sheet-x").onclick = close; return close;
  }

  const kit = {
    esc, num, fnum,
    /** big gradient heading (+ optional muted subline) */
    title(t, sub) { const h = add(`<h1 class="k-title">${esc(t)}</h1>`); kit.decode(h); if (sub) add(`<p class="k-sub">${esc(sub)}</p>`); },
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
      const lo = Math.min(0, ...all), hi = Math.max(0, ...all), stp = nice((hi - lo || 1) / 3), mn = Math.floor(lo / stp) * stp, mx = Math.ceil(hi / stp) * stp || stp, y = (v) => T + ph - ((v - mn) / (mx - mn)) * ph;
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
      c.insertAdjacentHTML("beforeend", `<svg class="k-svg" viewBox="0 0 ${W} ${H}">${g}<line class="k-base" x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}"/>${m}</svg>`);
      if (opts.onSelect) c.addEventListener("pointerdown", (e) => { const b = e.target.closest("[data-label]"); if (b) opts.onSelect(b.dataset.label); });
      return c;
    },
    /** progress bar with label: progress("Sign-ins", 1, 4) */
    progress(label, done, total) { return kit.card("", `<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:6px"><b>${esc(label)}</b><span style="color:var(--muted)">${done} of ${total}</span></div><div class="k-bar"><i style="width:${Math.round((done / Math.max(1, total)) * 100)}%"></i></div>`); },
    /** tabs: tabs({"Work": () => {...}, "Home": () => {...}}) — each builds its panel lazily */
    tabs(panels) {
      const names = Object.keys(panels), box = kit.card("");
      box.insertAdjacentHTML("beforeend", `<div class="k-tabs">${names.map((n, i) => `<button class="${i ? "" : "on"}">${esc(n)}</button>`).join("")}</div><div></div>`);
      const body = box.lastElementChild, show = (i) => { box.querySelectorAll(".k-tabs button").forEach((b, k) => b.classList.toggle("on", k === i)); body.innerHTML = ""; const prev = mount; mount = body; panels[names[i]](); mount = prev; };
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
        t.innerHTML = `<tr>${head.map((h, k) => `<th data-k="${k}">${esc(h)}${sortK === k ? (dir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr>` + rs.map((r, i) => `<tr style="animation-delay:${Math.min(i, 12) * 25}ms">${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
      };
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
      ly.forEach((r) => { if (r) W = Math.max(W, r.reduce((a, n) => a + cw(n.t), 0) + 14 * (r.length - 1)); }); W += 16;
      ly.forEach((r, k) => { if (!r) return; if (k) r.sort((p, q) => (p.inn[0]?.cx ?? 0) - (q.inn[0]?.cx ?? 0)); let x = (W - (r.reduce((a, n) => a + cw(n.t), 0) + 14 * (r.length - 1))) / 2; r.forEach((n) => { n.w = cw(n.t); n.x = x; n.cx = x + n.w / 2; n.y = 8 + k * 76; x += n.w + 14; }); });
      const H = 8 + ly.length * 76 - 46 + 8; let s = `<defs><marker id="ka" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L8,4L0,8z" fill="var(--muted)"/></marker></defs>`;
      E.forEach((e, k) => { const y1 = e.a.y + 30, y2 = e.b.y; s += `<path class="k-edge" style="animation-delay:${k * 110 + 200}ms" pathLength="1" marker-end="url(#ka)" d="M${e.a.cx},${y1} C${e.a.cx},${(y1 + y2) / 2} ${e.b.cx},${(y1 + y2) / 2} ${e.b.cx},${y2 - 2}"/>`; if (e.lab) s += `<text class="k-axis" x="${(e.a.cx + e.b.cx) / 2 + 4}" y="${(y1 + y2) / 2}">${esc(e.lab)}</text>`; });
      for (const n of N.values()) s += `<g class="k-node" style="animation:k-in .5s ${n.l * 130}ms both"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="30" rx="10"/><text x="${n.cx}" y="${n.y + 19}" text-anchor="middle">${esc(n.t)}</text></g>`;
      return kit.card(heading, `<svg class="k-svg" viewBox="0 0 ${W} ${H}" style="max-height:420px">${s}</svg>`);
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
    gauge(label, value, max = 100, sub = "") { const f = Math.max(0, Math.min(1, value / (max || 1))), tone = f >= 0.75 ? "#3fbf7f" : f >= 0.4 ? "var(--aur3)" : "#ff6b5f"; return kit.card("", `<div class="k-gauge"><svg viewBox="0 0 100 100"><circle class="k-ring-bg" cx="50" cy="50" r="40"/><circle class="k-ring" cx="50" cy="50" r="40" pathLength="1" stroke="${tone}" style="stroke-dasharray:${f} 1"/><text x="50" y="56" text-anchor="middle" style="font:750 20px system-ui;fill:var(--text)">${esc(String(value))}</text></svg><div><b style="font-size:15px">${esc(label)}</b><div style="color:var(--muted);font-size:12.5px">${esc(sub || `of ${max}`)}</div></div></div>`); },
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
      const cols = opts.cols || (innerWidth < 430 ? 3 : innerWidth < 720 ? 4 : 6), minH = opts.minH || 74;
      const cells = (list) => list.reduce((a, t) => a + Math.min(cols, t.span || 1), 0);
      let shown = tiles.slice(), rest = [];
      const mini = (t) => {
        if (t.spark) { const v = t.spark, mn = Math.min(...v), mx = Math.max(...v), pts = v.map((x, i) => `${(i / Math.max(1, v.length - 1)) * 100},${20 - ((x - mn) / (mx - mn || 1)) * 20}`).join(" "); return `<span class="k-mini"><svg viewBox="0 -2 100 24" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="var(--aur1)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg></span>`; }
        if (t.bar != null) return `<span class="k-mini" style="height:6px"><span class="k-bar" style="display:block"><i style="width:${Math.round(Math.max(0, Math.min(1, t.bar)) * 100)}%"></i></span></span>`;
        if (t.ring != null) { const f = Math.max(0, Math.min(1, t.ring)); return `<span class="k-mini" style="position:absolute;right:9px;bottom:9px;width:26px;height:26px"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" fill="none" stroke="var(--soft)" stroke-width="5"/><circle cx="18" cy="18" r="14" fill="none" stroke="var(--aur1)" stroke-width="5" stroke-linecap="round" pathLength="1" stroke-dasharray="${f} 1" transform="rotate(-90 18 18)"/></svg></span>`; }
        if (t.dots) return `<span class="k-mini" style="display:flex;gap:3px;align-items:flex-end">${t.dots.map((d) => `<i style="flex:1;height:${Math.max(3, d * 100)}%;border-radius:2px;background:${d ? "var(--aur1)" : "var(--soft)"}"></i>`).join("")}</span>`;
        return "";
      };
      const tileHtml = (t, i) => `<div class="k-tile" data-i="${i}" data-tone="${t.tone || ""}" style="grid-column:span ${Math.min(cols, t.span || 1)};animation-delay:${i * 35}ms"><span>${esc(t.title)}</span><b>${esc(t.value ?? "")}</b>${mini(t)}</div>`;
      // Size to the room actually left once laid out: the view's height budget minus what sits above and below the board.
      const fit = () => {
        const sheet = box.closest(".k-sheet-body"), top = box.getBoundingClientRect().top;
        const below = sheet ? 8 : Math.max(0, document.documentElement.scrollHeight - box.getBoundingClientRect().bottom - 4);
        const avail = Math.max(200, sheet ? sheet.getBoundingClientRect().bottom - top - 12 : (window.__VIEW_MAX || 640) - top - below);
        const maxRows = Math.max(1, Math.floor((avail + gap) / (minH + gap)));
        shown = tiles.slice(); if (Math.ceil(cells(shown) / cols) > maxRows) while (shown.length && Math.ceil((cells(shown) + 1) / cols) > maxRows) shown.pop();
        rest = tiles.slice(shown.length);
        const rows = Math.ceil((cells(shown) + (rest.length ? 1 : 0)) / cols), h = Math.max(minH, Math.min(opts.maxH || 132, Math.floor((avail - gap * (rows - 1)) / rows)));
        box.style.gridTemplateColumns = `repeat(${cols},1fr)`; box.style.gridAutoRows = `${h}px`;
        box.innerHTML = shown.map(tileHtml).join("") + (rest.length ? `<div class="k-tile more" data-more="1"><b>+${rest.length}</b><span>more</span></div>` : "");
      };
      box.style.gridTemplateColumns = `repeat(${cols},1fr)`; box.style.gridAutoRows = `${minH}px`;
      box.innerHTML = tiles.map(tileHtml).join("");
      requestAnimationFrame(() => requestAnimationFrame(fit)); addEventListener("load", fit); let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(fit, 120); });
      const open = (t, from) => openSheet(t.title, () => (t.peek ? t.peek() : kit.note(`${t.title}: ${t.value ?? ""}`)), from);
      const moreTile = { title: "More", peek: () => kit.board(rest, { cols: Math.min(cols, 3) }) };
      let holdT = 0, peekClose = null, held = false;
      box.addEventListener("pointerdown", (e) => { const el = e.target.closest(".k-tile"); if (!el) return; held = false; clearTimeout(holdT);
        holdT = setTimeout(() => { held = true; peekClose = open(el.dataset.more ? moreTile : shown[+el.dataset.i], el); }, 320); });
      addEventListener("pointerup", () => { clearTimeout(holdT); if (held && peekClose) { peekClose(); peekClose = null; } });
      box.addEventListener("click", (e) => { const el = e.target.closest(".k-tile"); if (!el || held) { held = false; return; } open(el.dataset.more ? moreTile : shown[+el.dataset.i], el); });
      return box;
    },
    /** the info guide — "Should know / Can know" behind a small (i) at the very end of the view. It never adds height:
     *  the layers open in a sheet inside the view. know({ "Should know": [...], "Can know": [...] })
     *  Items: "**Label:** text" strings (inline `code` ok) or {code:"…"} for a copyable block. */
    know(layers) {
      const names = Object.keys(layers).filter((k) => layers[k]?.length); if (!names.length) return null;
      const fmtI = (x) => esc(x).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
      const item = (x, i) => typeof x === "object" && x.code != null
        ? `<div class="k-item" style="transition-delay:${i * 45}ms"><pre class="k-code">${esc(x.code)}<button class="k-copy">Copy</button></pre></div>`
        : `<div class="k-item" style="transition-delay:${i * 45}ms"><span>${fmtI(x)}</span></div>`;
      const row = add(`<div class="k-info-row"><button class="k-info" aria-label="More about this">i</button></div>`), btn = row.firstElementChild;
      btn.addEventListener("click", () => openSheet("About this", (body) => {
        body.insertAdjacentHTML("beforeend", `<div class="k-depth" style="margin:0"><span class="k-knob"></span>${names.map((n, i) => `<button class="${i ? "" : "on"}" data-d="${i}">${esc(n.replace(/ know$/i, ""))}<em>${layers[n].length}</em></button>`).join("")}</div><div class="k-layers open"><div></div></div>`);
        const bar = body.querySelector(".k-depth"), knob = bar.querySelector(".k-knob"), inner = body.querySelector(".k-layers > div");
        const place = () => { const b = bar.querySelector("button.on"); knob.style.width = b.offsetWidth + "px"; knob.style.transform = `translateX(${b.offsetLeft - 4}px)`; };
        const show = (d) => { bar.querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.d === d)); place(); const w = inner.parentNode; w.classList.remove("open"); inner.innerHTML = `<div class="k-layer" style="padding:0 2px">${layers[names[d]].map(item).join("")}</div>`; void w.offsetWidth; requestAnimationFrame(() => w.classList.add("open")); };
        bar.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) show(+b.dataset.d); });
        inner.addEventListener("click", (e) => { const c = e.target.closest(".k-copy"); if (!c) return; parent.postMessage({ ctView: ID, copy: c.parentNode.firstChild.textContent }, "*"); c.textContent = "Copied"; c.classList.add("done"); setTimeout(() => { c.textContent = "Copy"; c.classList.remove("done"); }, 1400); });
        show(0); requestAnimationFrame(place);
      }, btn));
      return row;
    },
    /** escape hatch: append raw html (already trusted, written by the assistant) */
    html(h) { return add(h); },
  };
  window.kit = kit;
  // The fingertip, inside views too: if you just watch, it presents what's tucked away — deeper layers, other tabs,
  // row details, the "before" side — one at a time, long enough to read, then puts each back. Touch anything and it stops.
  let touched = false; addEventListener("pointerdown", (e) => { if (e.isTrusted) touched = true; }, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), readMs = (el) => Math.max(1800, Math.min(6500, 900 + (el?.textContent || "").length * 45));
  const hand = () => { let h = document.querySelector(".k-hand"); if (!h) { h = document.createElement("span"); h.className = "k-hand"; document.body.append(h); } return h; };
  async function press(el) {
    const r = el.getBoundingClientRect(), x = r.left + Math.min(r.width * 0.3, 40), y = r.top + Math.min(r.height / 2, 20), h = hand();
    h.style.transform = `translate(${x}px,${y}px)`; h.classList.add("on"); await wait(480); if (touched) return false;
    const rp = document.createElement("span"); rp.className = "k-ripple"; rp.style.left = x + "px"; rp.style.top = y + "px"; document.body.append(rp); setTimeout(() => rp.remove(), 700);
    h.classList.add("press"); await wait(180); h.classList.remove("press"); el.click(); return true;
  }
  async function present() {
    await wait(3200); if (!window.__VIEW_HAND || touched || matchMedia("(prefers-reduced-motion: reduce)").matches) return; // off unless turned on in chat Settings
    const plan = [];
    const rank = (t) => ({ bad: 0, warn: 1 })[t.dataset.tone] ?? 2;
    [...document.querySelectorAll(".k-board > .k-tile:not(.more)")].sort((a, b) => rank(a) - rank(b)).forEach((t) => plan.push({ el: t, backSel: () => document.querySelector(".k-sheet.on .k-sheet-x"), readSel: () => document.querySelector(".k-sheet.on .k-sheet-body") }));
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
  // Fit one screen: if a non-board view runs taller than the room it has, later pieces fold into "More" (in order).
  let fitted = false;
  const fitView = () => {
    const max = window.__VIEW_MAX; if (fitted || !max || document.querySelector(".k-board, .k-fold")) return;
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
  let last = 0; const report = () => { const h = Math.ceil(document.documentElement.scrollHeight); if (Math.abs(h - last) > 2) { last = h; parent.postMessage({ ctView: ID, h }, "*"); } };
  new ResizeObserver(report).observe(document.documentElement); addEventListener("load", report); setTimeout(report, 50); setTimeout(report, 600);
  addEventListener("error", (e) => { const d = document.createElement("div"); d.className = "k-card"; d.style.color = "#ff6b5f"; d.textContent = "View error: " + e.message; document.body.append(d); });
}
