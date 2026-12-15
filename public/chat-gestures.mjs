// Message gestures shared by every chat (People rooms and the AI chats), so they feel like one app:
// hold (or right-click) → reactions + actions · double-tap → ❤️ · swipe right on a bubble → reply.
// Swipe uses touch events on the log and locks direction on the first move (iOS cancels pointer streams when it
// guesses a scroll); only the bubble moves, never the page.
export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

/**
 * root: positioned container for the floating sheet · log: scroll container holding the rows.
 * rowSelector: a message row · bubbleOf(row): the element that moves/scales · mine(row): your own message?
 * reacted(row) → [emoji…] you've added · react(row, emoji, on) · reply(row) · actions(row) → [[label, fn]…]
 */
export function createChatGestures({ root, log, rowSelector, bubbleOf = (row) => row, mine = () => false, reacted = () => [], react = () => {}, reply = null, actions = () => [], skip = "a, button, iframe, input, textarea, select, summary, .ct-view, .ct-code pre, .ct-table" }) {
  const sheet = el("div", "pc-sheet"); sheet.hidden = true; sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-label", "Message actions");
  root.append(sheet);
  let sheetFor = null;
  const outside = (e) => { if (!sheet.contains(e.target)) close(); };
  function close() { sheet.hidden = true; sheetFor?.classList.remove("pc-held"); sheetFor = null; document.removeEventListener("pointerdown", outside, true); }
  function open(row) {
    close();
    const emojis = el("div", "pc-sheet-emojis"), acts = el("div", "pc-sheet-actions"), on = new Set(reacted(row));
    for (const emoji of REACTIONS) {
      const b = el("button", "pc-sheet-emoji", emoji); b.type = "button"; b.setAttribute("aria-pressed", String(on.has(emoji))); b.setAttribute("aria-label", `React ${emoji}`);
      b.onclick = () => { close(); react(row, emoji, !on.has(emoji)); }; emojis.append(b);
    }
    for (const [label, fn] of [...(reply ? [["Reply", () => reply(row)]] : []), ...actions(row)]) {
      const b = el("button", "pc-sheet-act", label); b.type = "button"; b.onclick = () => { close(); fn(); }; acts.append(b);
    }
    sheet.replaceChildren(emojis, ...(acts.children.length ? [acts] : [])); sheet.hidden = false; sheetFor = row; row.classList.add("pc-held");
    const box = root.getBoundingClientRect(), r = bubbleOf(row).getBoundingClientRect(), h = sheet.offsetHeight, w = sheet.offsetWidth;
    const top = r.top - box.top - h - 8 > 8 ? r.top - box.top - h - 8 : Math.min(box.height - h - 8, r.bottom - box.top + 8);
    const want = mine(row) ? r.right - box.left - w : r.left - box.left;
    sheet.style.top = Math.max(8, top) + "px"; sheet.style.left = Math.max(8, Math.min(box.width - w - 8, want)) + "px";
    sheet.querySelector("button")?.focus({ preventScroll: true });
    setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
  }
  sheet.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
  log.addEventListener("scroll", () => { if (!sheet.hidden) close(); }, { passive: true });

  function heart(row) {
    const on = !reacted(row).includes("❤️");
    if (on) { const pop = el("span", "pc-heart-pop", "❤️"); row.append(pop); setTimeout(() => pop.remove(), 700); }
    react(row, "❤️", on);
  }

  // Swipe right → reply (delegated, one listener set per log).
  const swipe = { row: null, x: 0, y: 0, dx: 0, mode: null, active: false, fired: false };
  log.addEventListener("touchstart", (e) => {
    swipe.fired = false; if (!reply || e.touches.length !== 1) { swipe.row = null; return; }
    const t = e.touches[0], hit = document.elementFromPoint(t.clientX, t.clientY), row = hit?.closest?.(rowSelector);
    if (!row || !log.contains(row) || hit.closest(skip)) { swipe.row = null; return; }
    Object.assign(swipe, { row, x: t.clientX, y: t.clientY, dx: 0, mode: null, active: false });
  }, { passive: true });
  log.addEventListener("touchmove", (e) => {
    if (!swipe.row) return;
    const t = e.touches[0], mx = t.clientX - swipe.x, my = t.clientY - swipe.y;
    if (!swipe.mode) {
      if (Math.abs(mx) < 6 && Math.abs(my) < 6) return;
      swipe.mode = mx > 0 && Math.abs(mx) > Math.abs(my) * 1.1 ? "reply" : "scroll";
      if (swipe.mode === "reply") { swipe.active = true; swipe.row.classList.add("pc-swiping"); bubbleOf(swipe.row).style.transition = "none"; }
    }
    if (swipe.mode !== "reply") return;
    e.preventDefault();
    const raw = Math.max(0, mx), dx = raw < 64 ? raw : 64 + (raw - 64) * 0.25;
    if (swipe.dx < 64 && dx >= 64) navigator.vibrate?.(6);
    swipe.dx = dx; bubbleOf(swipe.row).style.transform = `translateX(${dx}px)`; swipe.row.style.setProperty("--pc-swipe", String(Math.min(1, dx / 64)));
  }, { passive: false });
  const swipeEnd = () => {
    const { row, dx, active } = swipe; swipe.row = null; swipe.mode = null; swipe.active = false; if (!row || !active) return;
    const b = bubbleOf(row); b.style.transition = "transform .22s cubic-bezier(.22,1.2,.36,1)"; b.style.transform = "";
    row.style.setProperty("--pc-swipe", "0"); setTimeout(() => { row.classList.remove("pc-swiping"); b.style.transition = ""; }, 240);
    if (dx >= 64) { swipe.fired = true; reply(row); }
  };
  log.addEventListener("touchend", swipeEnd); log.addEventListener("touchcancel", swipeEnd);

  // Hold / right-click / double-tap, per row.
  function attach(row) {
    if (row.dataset.gestures) return; row.dataset.gestures = "1";
    let timer = null, sx = 0, sy = 0, held = false, lastTap = 0;
    const stop = () => { clearTimeout(timer); timer = null; window.removeEventListener("pointerup", up, true); window.removeEventListener("pointercancel", stop, true); window.removeEventListener("pointermove", move, true); };
    const move = (e) => { if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8 || swipe.active) { clearTimeout(timer); timer = null; } };
    const up = (e) => {
      const wasHeld = held, moved = Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10; stop();
      if (wasHeld || moved || swipe.fired || e.target.closest(skip)) return;
      const t = Date.now();
      if (t - lastTap < 320) { lastTap = 0; heart(row); } else lastTap = t;
    };
    row.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest(skip)) return;
      sx = e.clientX; sy = e.clientY; held = false;
      window.addEventListener("pointerup", up, true); window.addEventListener("pointercancel", stop, true); window.addEventListener("pointermove", move, true);
      timer = setTimeout(() => { timer = null; held = true; navigator.vibrate?.(8); open(row); }, 420);
    });
    row.addEventListener("contextmenu", (e) => { if (e.target.closest("a, iframe, .ct-view")) return; e.preventDefault(); clearTimeout(timer); open(row); });
  }

  // Reaction badges on a row (same look as People rooms). counts: [{emoji, count, me}]
  function paintReactions(row, counts, pop = null) {
    let list = row.querySelector(":scope > .pc-reactions");
    if (!list) { list = el("div", "pc-reactions"); row.append(list); }
    list.replaceChildren();
    for (const r of counts) {
      if (!REACTIONS.includes(r.emoji) || !(r.count > 0)) continue;
      const b = el("button", "pc-reaction" + (pop === r.emoji ? " pc-pop" : "")); b.type = "button"; b.setAttribute("aria-pressed", String(!!r.me));
      b.append(el("span", "pc-reaction-emoji", r.emoji)); if (r.count > 1) b.append(el("span", "pc-reaction-count", String(r.count)));
      b.onclick = (e) => { e.stopPropagation(); react(row, r.emoji, !r.me); }; list.append(b);
    }
    list.hidden = !list.children.length; row.classList.toggle("pc-reacted", !list.hidden);
  }
  return { attach, open, close, heart, paintReactions, get swiping() { return swipe.active; } };
}
