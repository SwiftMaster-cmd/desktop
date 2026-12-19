import { rich, calcRows, placeTabIndicators, viewSource } from "./chat-rich.mjs";
import { kitMain } from "./ct-kit.mjs";
import { vizCore, vizMain } from "./ct-viz.mjs";

// Rich agent replies run in opaque-origin frames. Human messages never enter this renderer.
// The host bridge accepts only a frame it created, and never sends a chat or runs a host command.
const VIEW_VARS = ["--text", "--muted", "--canvas", "--aur1", "--aur2", "--aur3", "--aur4", "--aur-glow", "--ct-tile", "--ct-soft", "--ct-line", "--s1", "--s2", "--s3", "--s4", "--s5", "--s6", "--s7", "--s8"];
const CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
const shell = (vars = "", dark = false) => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${vars};color-scheme:${dark ? "dark" : "light"}}body{margin:0}</style>`;

export function peopleViewDocument(source, { id, vars = "", dark = false, maxHeight = 500 } = {}) {
  return `${shell(vars, dark)}<script>window.__VIEW_ID=${JSON.stringify(id)};window.__VIEW_MAX=${maxHeight};window.__VIEW_HAND=false;(${kitMain.toString()})();(${vizMain.toString()})((${vizCore.toString()})())<\/script></head><body>${viewSource(source)}</body></html>`;
}

export function peopleAgentMarkup(message, me) {
  if (message.visibility === "owner" && me !== "owner") return null;
  return ["ai", "claude", "codex", "grok"].includes(message.from) ? rich(String(message.text ?? "")) : null;
}

export function mountPeopleRich({ root, log, prefill, resize = () => {}, store }) {
  const frames = new Map(), runs = new Map();
  const source = (event, map, key) => {
    const entry = event.data && map.get(event.data[key]);
    return entry && event.source === entry.frame.contentWindow && entry.frame.isConnected && root.contains(entry.frame) ? entry : null;
  };
  const shown = (frame) => !root.hidden && document.visibilityState !== "hidden";
  const tell = (frame) => frame.contentWindow?.postMessage({ ctVisible: shown(frame) }, "*");
  const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
    for (const e of entries) e.target.contentWindow?.postMessage({ ctVisible: e.isIntersecting && shown(e.target) }, "*");
  }, { threshold: [0, .15] }) : null;
  function sweep() {
    for (const [id, entry] of frames) if (!entry.frame.isConnected) { observer?.unobserve(entry.frame); frames.delete(id); }
    for (const [id, run] of runs) if (!run.frame.isConnected) { clearTimeout(run.timer); runs.delete(id); }
  }
  function mount() {
    sweep();
    if (root.hidden) return;
    for (const view of log.querySelectorAll(".ct-view:not(.ct-mounted)")) {
      const code = view.querySelector(".ct-view-src")?.content.textContent ?? "";
      if (!code.trim() || !view.offsetParent) continue;
      const id = "pcv-" + crypto.randomUUID(), frame = document.createElement("iframe"), row = view.closest(".pc-row");
      const cs = getComputedStyle(view), vars = VIEW_VARS.map((key) => `${key.replace("--ct-", "--")}:${cs.getPropertyValue(key).trim() || "initial"}`).join(";");
      const maxHeight = Math.max(320, Math.min(720, log.clientHeight - 35));
      const dark = document.documentElement.dataset.theme === "dark";
      frame.setAttribute("sandbox", "allow-scripts"); frame.setAttribute("referrerpolicy", "no-referrer");
      frame.className = "ct-view-frame"; frame.title = "Agent view"; frame.style.colorScheme = dark ? "dark" : "light";
      frame.srcdoc = peopleViewDocument(code, { id, vars, dark, maxHeight });
      frames.set(id, { frame, row, view, canStore: row?.dataset.store === "true" });
      view.classList.add("ct-mounted");
      frame.addEventListener("load", () => { view.classList.add("ct-view-ready"); tell(frame); }, { once: true });
      view.append(frame); observer?.observe(frame);
    }
    log.querySelectorAll(".ct-calc").forEach(calcRows); placeTabIndicators(log);
  }
  function visibility() { for (const { frame } of frames.values()) tell(frame); }
  function cleanup() {
    for (const { frame } of frames.values()) { observer?.unobserve(frame); frame.remove(); }
    frames.clear();
    for (const run of runs.values()) { clearTimeout(run.timer); run.frame.remove(); }
    runs.clear();
  }
  function message(event) {
    const entry = source(event, frames, "ctView");
    if (entry) {
      const data = event.data, { frame, row, view } = entry;
      if (data.store) {
        const { req, op, ns, key, value } = data.store;
        const reply = (result) => frame.contentWindow?.postMessage({ ctStore: req, ...result }, "*");
        if (!entry.canStore || !store) { reply({ error: "Storage is available only in an owner-approved agent view." }); return; }
        if (!["get", "set", "append", "delete"].includes(op)) { reply({ error: "Unsupported storage operation." }); return; }
        Promise.resolve(store({ message: row.dataset.message, room: row.dataset.room, op, ns, key, value }))
          .then((result) => reply({ data: result ?? {} })).catch((error) => reply({ error: error.message || "Save failed" }));
        return;
      }
      if (data.room) { frame.contentWindow?.postMessage({ ctRoom: data.room.req, error: "Shared device state is unavailable in People chat." }, "*"); return; }
      if (typeof data.ask === "string") { prefill(data.ask.slice(0, 8000), row?.dataset.agent); return; }
      if (typeof data.copy === "string") { navigator.clipboard?.writeText(data.copy.slice(0, 200000)).catch(() => {}); return; }
      if (typeof data.sheet === "boolean") {
        frame.classList.toggle("ct-sheet-frame", data.sheet);
        if (data.sheet) { entry.height = frame.style.height; frame.style.height = `${Math.min(innerHeight * .8, 640)}px`; }
        else if (entry.height != null) { frame.style.height = entry.height; delete entry.height; }
        resize(); return;
      }
      if (typeof data.h === "number" && Number.isFinite(data.h)) {
        const height = `${Math.min(12000, Math.max(40, data.h))}px`;
        if (entry.height != null) entry.height = height; else frame.style.height = height;
        view.classList.add("ct-view-ready"); view.classList.toggle("ct-view-slim", data.h <= 52); resize();
      }
      return;
    }
    const run = source(event, runs, "ctRun");
    if (!run) return;
    if (event.data.t === "done") { clearTimeout(run.timer); run.widget.classList.remove("ct-running"); if (run.kind !== "html") run.frame.remove(); runs.delete(event.data.ctRun); return; }
    if (!["log", "err", "ret"].includes(event.data.t) || typeof event.data.a !== "string" || run.out.children.length > 200) return;
    const line = document.createElement("div"); line.className = "ct-run-line" + (event.data.t === "err" ? " ct-run-err" : ""); line.textContent = event.data.a.slice(0, 20000); run.out.append(line); resize();
  }
  async function click(event) {
    const target = event.target.closest?.(".pc-rich button, .pc-rich .ct-st, .pc-rich .ct-person");
    if (!target) return;
    if (target.matches(".ct-choice")) { prefill(target.dataset.send, target.closest(".pc-row")?.dataset.agent); return; }
    if (target.matches(".ct-copy")) { try { await navigator.clipboard.writeText(target.closest(".ct-code").querySelector("pre").textContent); target.textContent = "Copied"; } catch { target.textContent = "Can't copy"; } return; }
    if (target.matches(".ct-code-more")) { const block = target.closest(".ct-code"); block.classList.toggle("ct-expanded"); target.textContent = block.classList.contains("ct-expanded") ? "Show less" : "Show all lines"; return; }
    if (target.matches(".ct-tab-btn")) {
      const widget = target.closest(".ct-tabsw");
      widget.querySelectorAll(".ct-tab-btn").forEach((b) => { const on = b === target; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); });
      widget.querySelectorAll(".ct-tabpanel").forEach((panel) => { panel.hidden = panel.dataset.tab !== target.dataset.tab; });
      placeTabIndicators(widget); mount(); return;
    }
    if (target.matches(".ct-stat.ct-flippable")) { target.classList.toggle("ct-flipped"); return; }
    if (target.matches(".ct-cmp-switch button")) { const widget = target.closest(".ct-compare"); widget.classList.toggle("ct-side-a", target.dataset.side === "a"); widget.classList.toggle("ct-side-b", target.dataset.side === "b"); widget.querySelectorAll(".ct-cmp-switch button").forEach((b) => b.classList.toggle("on", b === target)); return; }
    if (target.matches(".ct-st")) { target.classList.toggle("ct-expanded"); return; }
    if (target.matches(".ct-person")) { target.classList.toggle("ct-open"); return; }
    if (target.matches(".ct-run-go")) run(target.closest(".ct-run"));
  }
  function run(widget) {
    if (widget.classList.contains("ct-running")) return;
    const kind = widget.dataset.kind, code = widget.querySelector("code").textContent, out = widget.querySelector(".ct-run-out");
    const id = "pcr-" + crypto.randomUUID(), frame = document.createElement("iframe");
    out.hidden = false; out.replaceChildren(); widget.classList.add("ct-running");
    frame.setAttribute("sandbox", "allow-scripts"); frame.setAttribute("referrerpolicy", "no-referrer"); frame.title = "Sandboxed run"; frame.className = kind === "html" ? "ct-run-view" : "ct-run-hidden";
    const hook = `<script>(()=>{const send=(t,a)=>parent.postMessage({ctRun:${JSON.stringify(id)},t,a:a.map(x=>{try{return typeof x==="string"?x:JSON.stringify(x)}catch{return String(x)}}).join(" ")},"*");console.log=(...a)=>send("log",a);console.info=console.log;console.warn=console.log;console.error=(...a)=>send("err",a);window.__done=()=>send("done",[]);addEventListener("error",e=>send("err",[e.message]));})()<\/script>`;
    const safe = code.replace(/<\/script/gi, "<\\/script");
    frame.srcdoc = shell() + hook + "</head><body>" + (kind === "html" ? code + "<script>setTimeout(()=>__done(),1500)<\/script>" : `<script type="module">try{await(async()=>{${safe}\n})()}catch(e){console.error(String(e))}finally{__done()}<\/script>`) + "</body></html>";
    const timer = setTimeout(() => { frame.remove(); widget.classList.remove("ct-running"); runs.delete(id); }, 5000);
    runs.set(id, { frame, widget, out, timer, kind }); (kind === "html" ? out : widget).append(frame);
  }
  const input = (e) => { const widget = e.target.closest?.(".ct-calc"); if (widget) calcRows(widget); };
  const toggle = () => { mount(); resize(); };
  window.addEventListener("message", message); document.addEventListener("visibilitychange", visibility);
  log.addEventListener("click", click); log.addEventListener("input", input); log.addEventListener("toggle", toggle, true);
  return { mount, visibility, cleanup, destroy() { cleanup(); observer?.disconnect(); window.removeEventListener("message", message); document.removeEventListener("visibilitychange", visibility); log.removeEventListener("click", click); log.removeEventListener("input", input); log.removeEventListener("toggle", toggle, true); } };
}
