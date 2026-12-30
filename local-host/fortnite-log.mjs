// Fortnite progress log (owner Dec 30): when the Switch shows more Fortnite time, read fortnite.gg's per-mode totals through the
// agent browser (fortnite.gg's own `&api=1` JSON; plain fetches get a Cloudflare challenge) and append a time-stamped snapshot with
// what changed — matches, kills, wins, minutes, and whether kills per match went up or down — to desktop-local/fortnite-log.jsonl.
// Fortnite.gg can lag the Switch, so after a rise it keeps re-reading (at most every 15 min) for up to 3 hours until the totals move.
import { readFile, writeFile, appendFile, rename, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";

export const MODES = ["br", "reload", "ranked", "ranked-reload", "blitz"];
const NUM = ["matches", "kills", "wins", "time"];
const pick = (s) => ({ matches: +s.matches || 0, kills: +s.kills || 0, wins: +s.wins || 0, time: +s.time || 0, rank: String(s.rank_text ?? "") });
const kpm = (m) => (m?.matches ? m.kills / m.matches : null);

/** What changed between two snapshots, per mode, plus a one-line trend for each mode that saw play. */
export function diff(prev = {}, cur = {}) {
  const modes = {}; let changed = false;
  for (const k of Object.keys(cur)) {
    const a = prev[k] ?? { matches: 0, kills: 0, wins: 0, time: 0, rank: "" }, b = cur[k], d = {};
    for (const n of NUM) d[n] = b[n] - a[n];
    if (NUM.every((n) => d[n] === 0) && a.rank === b.rank) continue;
    changed = true;
    if (NUM.some((n) => d[n] < 0)) { modes[k] = { ...d, trend: "reset" }; continue; } // the site reset or re-counted
    const now = d.matches ? d.kills / d.matches : null, before = kpm(a);
    const trend = now == null || before == null ? "new" : now > before + 0.05 ? "up" : now < before - 0.05 ? "down" : "even";
    modes[k] = { ...d, kpm: now == null ? null : +now.toFixed(2), kpmBefore: before == null ? null : +before.toFixed(2), trend, ...(a.rank !== b.rank ? { rank: [a.rank, b.rank] } : {}) };
  }
  return { changed, modes };
}

export function createFortniteLog({ dataDir, player = "WizardKhan44337", switchMinutes = () => null, browse, now = () => Date.now(), accessCheck = () => null, log = () => {} } = {}) {
  const file = join(dataDir, "fortnite-log.jsonl"), stFile = join(dataDir, "fortnite-log-state.json");
  const loadSt = () => readFile(stFile, "utf8").then(JSON.parse).catch(() => ({}));
  const saveSt = async (s) => { await mkdir(dataDir, { recursive: true }); await writeFile(stFile + ".new", JSON.stringify(s)); await rename(stFile + ".new", stFile); };
  const entries = () => readFile(file, "utf8").then((t) => t.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)).catch(() => []);
  async function read() {
    const out = {};
    for (const m of MODES) {
      const j = await browse(`https://fortnite.gg/stats/${m}?player=${encodeURIComponent(player)}&api=1`);
      if (!j?.stats) return null; out[m] = pick(j.stats);
    }
    return out;
  }
  let busy = false;
  async function tick({ force = false } = {}) {
    if (busy) return { skipped: "busy" }; busy = true;
    try {
      const st = await loadSt(), t = now(), sw = await switchMinutes();
      const rose = sw != null && st.switchMin != null && sw > st.switchMin;
      if (rose) st.pendingUntil = t + 3 * 3600e3;
      if (sw != null) st.switchMin = sw;
      const due = force || !st.lastSnapAt || rose || ((st.pendingUntil ?? 0) > t && t - (st.lastReadAt ?? 0) >= 15 * 60e3);
      if (!due) { await saveSt(st); return { skipped: "no new play" }; }
      st.lastReadAt = t; const snap = await read();
      if (!snap) { st.lastError = "read"; await saveSt(st); return { ok: false }; }
      const all = await entries(), last = all.at(-1), d = diff(last?.modes, snap);
      let entry = null;
      if (!last || d.changed) {
        entry = { at: new Date(t).toISOString(), switchMin: sw, modes: snap, delta: last ? d.modes : null };
        await mkdir(dataDir, { recursive: true }); await appendFile(file, JSON.stringify(entry) + "\n");
        st.lastSnapAt = t; if (last) st.pendingUntil = 0; log(`fortnite: logged ${Object.keys(d.modes).join(",") || "first snapshot"}`);
      }
      st.lastError = null; await saveSt(st);
      return { ok: true, logged: !!entry, entry };
    } finally { busy = false; }
  }
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(body)); return true; };
  async function handler(req, res) {
    const u = new URL(req.url, "http://x"); if (u.pathname !== "/local/fortnite/log") return false;
    const denied = accessCheck(req); if (denied) return json(res, 403, { error: denied });
    if (req.method !== "GET") return json(res, 405, { error: "Read only." });
    const all = await entries(), st = await loadSt(), n = Math.min(500, +u.searchParams.get("limit") || 50);
    return json(res, 200, { player, latest: all.at(-1) ?? null, entries: all.slice(-n).reverse(), switchMin: st.switchMin ?? null, waitingForSite: (st.pendingUntil ?? 0) > now(), lastReadAt: st.lastReadAt ? new Date(st.lastReadAt).toISOString() : null, lastError: st.lastError ?? null });
  }
  return Object.assign(handler, { tick, entries, read });
}

/** Reads one fortnite.gg JSON page in the shared agent browser — only when nobody has used it for 10 minutes. */
export function agentBrowse({ command, home }) {
  return async (url) => {
    const cur = await command("url").catch(() => null); if (!cur?.ok) return null;
    const mine = /^https:\/\/fortnite\.gg\//.test(cur.url ?? "") || /^about:blank/.test(cur.url ?? "");
    const idle = await stat(join(home, "last-url")).then((s) => Date.now() - s.mtimeMs > 10 * 60e3).catch(() => true);
    if (!mine && !idle) return null; // someone (owner or another agent) is using the browser
    const o = await command("open", { url }); if (!o?.ok || /just a moment/i.test(o.title ?? "")) return null;
    const t = await command("text"); try { return JSON.parse(String(t?.text ?? "").trim()); } catch { return null; }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) { // node local-host/fortnite-log.mjs check [--force]
  const { command, HOME } = await import("./agent-browser.mjs");
  const { createNintendo } = await import("./nintendo.mjs");
  const dataDir = process.env.DESKTOP_DATA ?? new URL("../../desktop-local", import.meta.url).pathname;
  const nin = createNintendo({ dataDir });
  const fl = createFortniteLog({ dataDir, switchMinutes: () => nin.store.titles().find((x) => /fortnite/i.test(x.name))?.minutes ?? null, browse: agentBrowse({ command, home: HOME }), log: console.log });
  console.log(JSON.stringify(await fl.tick({ force: process.argv.includes("--force") }), null, 1)); nin.close(); process.exit(0);
}
