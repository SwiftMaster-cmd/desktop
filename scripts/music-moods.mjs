#!/usr/bin/env node
// Song moods: what each saved song is about, how it feels, its energy — looked up once per song through Antigravity
// (~/.local/bin/research, Google-sourced) and kept next to the library, so "something hype" / "chill" / "sad" finds the right songs.
//   node scripts/music-moods.mjs scan [--limit=N]     look up songs that don't have moods yet (the daily timer runs this)
//   node scripts/music-moods.mjs find "words" [--energy=7-10] [--n=20]   best matches as JSON, ready for kit.music({ queue, label })
//   node scripts/music-moods.mjs list                 every song with its energy and feel
//   node scripts/music-moods.mjs check                counts: songs, with moods, missing (exit 1 if a scan is overdue)
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const STORE = process.env.MUSIC_MOODS ?? join(here, "..", "..", "desktop-local", "music-moods.json");
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`;
const RESEARCH = process.env.RESEARCH_BIN ?? join(process.env.HOME ?? "", ".local/bin/research");

const api = async (path) => { const r = await fetch(base + path, { headers: { origin: base, "sec-fetch-site": "same-origin" } }); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); };
export async function librarySongs(get = api) {
  const { albums = [] } = await get("/local/music/api/albums?type=alphabeticalByName");
  return (await Promise.all(albums.map((a) => get(`/local/music/api/album/${a.id}`).then((x) => x.songList || [], () => [])))).flat();
}
export const load = async (file = STORE) => { try { return JSON.parse(await readFile(file, "utf8")); } catch { return { songs: {} }; } };
export async function save(db, file = STORE) { await mkdir(dirname(file), { recursive: true }); await writeFile(file + ".tmp", JSON.stringify(db, null, 1)); await rename(file + ".tmp", file); }

// Same cleanup the player shows: "Witt Lowry - Move On (Prod. By Dan Haynes)" → "Move On"
export const cleanTitle = (title = "", artist = "") => {
  let t = String(title).trim();
  if (artist) t = t.replace(new RegExp(`^${artist.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[-–—:|]\\s*`, "i"), "");
  return t.replace(/\s*[([]\s*prod(?:uced)?\.?\s*(?:by)?\s*[^)\]]+[)\]]\s*/i, " ").trim() || title;
};
export const question = (s) => `Song "${cleanTitle(s.title, s.artist)}" by ${s.artist || "unknown artist"}${s.year ? ` (${s.year})` : ""}. Reply ONLY with one JSON object, no prose: {"meaning": "1-2 sentences on what the song is about", "feel": ["3-5 mood words"], "energy": 1-10, "tempo": "slow|mid|fast", "themes": ["..."], "good_for": ["situations, e.g. late night drive, workout, studying, sad, hype, sleep, focus"], "confidence": "high|medium|low"}`;
export function parse(text) {
  const m = /```json\s*([\s\S]*?)```/.exec(text) ?? /(\{[\s\S]*?"energy"[\s\S]*?\})/.exec(text);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    const list = (v) => (Array.isArray(v) ? v : []).map((x) => String(x).toLowerCase().trim()).filter(Boolean).slice(0, 8);
    const energy = Math.max(1, Math.min(10, Math.round(Number(j.energy)))) || null;
    return { meaning: String(j.meaning ?? "").slice(0, 600), feel: list(j.feel), energy, tempo: ["slow", "mid", "fast"].includes(j.tempo) ? j.tempo : null, themes: list(j.themes), good_for: list(j.good_for), confidence: ["high", "medium", "low"].includes(j.confidence) ? j.confidence : "low" };
  } catch { return null; }
}
const ask = (q) => new Promise((ok) => execFile(RESEARCH, [q, "--timeout=240"], { timeout: 300000, maxBuffer: 4 << 20 }, (e, out) => ok(e ? "" : String(out))));

export async function scan({ limit = Infinity, get = api, research = ask, file = STORE, log = console.log } = {}) {
  const db = await load(file), songs = await librarySongs(get);
  const todo = songs.filter((s) => !db.songs[s.id]?.mood);
  let done = 0, failed = 0;
  for (const s of todo.slice(0, limit)) {
    const mood = parse(await research(question(s)));
    const prev = db.songs[s.id] ?? {};
    db.songs[s.id] = { id: s.id, title: s.title, clean: cleanTitle(s.title, s.artist), artist: s.artist, album: s.album, art: s.art, duration: s.duration, ...(mood ? { mood, at: new Date().toISOString() } : { tries: (prev.tries ?? 0) + 1, lastTry: new Date().toISOString() }) };
    mood ? done++ : failed++;
    await save(db, file); // after each song, so a long scan keeps what it found
    log(`${mood ? "✓" : "✗"} ${cleanTitle(s.title, s.artist)}${mood ? ` · energy ${mood.energy} · ${mood.feel.join(", ")}` : " · no answer, retried next run"}`);
  }
  db.lastScan = new Date().toISOString(); db.library = songs.length; await save(db, file);
  return { library: songs.length, new: todo.length, done, failed };
}

// Words people say → what to look for. Energy words set a range; the rest match feel/themes/good_for.
const ENERGY = [[/\b(hype|hyped|pump|pumped|gym|workout|turn up|lit|high energy|energetic|run|running|party)\b/, [7, 10]], [/\b(chill|calm|relax|relaxed|mellow|soft|sleep|wind down|low energy|study|focus)\b/, [1, 5]], [/\b(mid|medium|steady|drive|driving|cruise)\b/, [4, 7]]];
export function find(db, words = "", { energy = null, n = 20 } = {}) {
  const q = String(words).toLowerCase();
  let range = energy; if (!range) for (const [rx, r] of ENERGY) if (rx.test(q)) { range = r; break; }
  const terms = q.split(/[^a-z0-9']+/).filter((w) => w.length > 2 && !["song", "songs", "music", "something", "play", "some", "the", "that", "with", "energy"].includes(w));
  const scored = Object.values(db.songs).filter((s) => s.mood).map((s) => {
    const m = s.mood, bag = [...m.feel, ...m.themes, ...m.good_for, m.tempo ?? "", m.meaning.toLowerCase()].join(" | ");
    let score = terms.reduce((a, w) => a + (m.feel.some((f) => f.includes(w)) ? 3 : m.good_for.some((f) => f.includes(w)) ? 3 : bag.includes(w) ? 1 : 0), 0);
    if (range && m.energy) score += m.energy >= range[0] && m.energy <= range[1] ? 4 : -Math.min(Math.abs(m.energy - range[0]), Math.abs(m.energy - range[1]));
    return { s, score };
  }).filter((x) => x.score > 0 || (!terms.length && !range)).sort((a, b) => b.score - a.score || (b.s.mood.energy ?? 0) - (a.s.mood.energy ?? 0));
  return scored.slice(0, n).map(({ s, score }) => ({ id: s.id, title: s.title, artist: s.artist, album: s.album, art: s.art, duration: s.duration, energy: s.mood.energy, feel: s.mood.feel, score }));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), flag = (k) => rest.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
  if (cmd === "scan") { const r = await scan({ limit: Number(flag("limit")) || Infinity }); console.log(JSON.stringify(r)); return; }
  const db = await load();
  if (cmd === "find") { const e = flag("energy")?.split("-").map(Number); console.log(JSON.stringify(find(db, rest.filter((a) => !a.startsWith("--")).join(" "), { energy: e?.length === 2 ? e : null, n: Number(flag("n")) || 20 }), null, 1)); return; }
  if (cmd === "list") { for (const s of Object.values(db.songs)) console.log(`${s.mood ? String(s.mood.energy).padStart(2) : " ?"}  ${s.clean ?? s.title}  ·  ${s.mood ? s.mood.feel.join(", ") : "not looked up yet"}`); return; }
  if (cmd === "check") { const songs = await librarySongs(), have = songs.filter((s) => db.songs[s.id]?.mood).length; const r = { library: songs.length, withMoods: have, missing: songs.length - have, lastScan: db.lastScan ?? null }; console.log(JSON.stringify(r)); if (r.missing && (!db.lastScan || Date.now() - Date.parse(db.lastScan) > 36 * 3600e3)) process.exitCode = 1; return; }
  console.log("usage: music-moods scan [--limit=N] | find \"words\" [--energy=a-b] [--n=20] | list | check");
}
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error("music-moods: " + e.message); process.exitCode = 1; });
