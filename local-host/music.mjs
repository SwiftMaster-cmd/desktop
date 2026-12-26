// Music: play and manage your own library (Navidrome on this laptop). Owner-only, same boundary as /local/photos.
// The Navidrome login stays on this laptop (data-hub-runtime/navidrome-login.json, mode 0600) and is never sent to the browser.
import { readFile, writeFile, rename, mkdir, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join, basename, extname } from "node:path";
import { homedir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { codexAccessError } from "./codex-tools.mjs";
import { MUSIC_PAGE } from "./music-page.mjs";

const ID = /^[\w.:-]{1,80}$/;
const AUDIO = new Set([".mp3", ".m4a", ".flac", ".ogg", ".opus", ".wav", ".aac"]);
const MAX_UPLOAD = 300 * 1024 * 1024;

/** A safe file name for an uploaded track: no path, no odd characters, audio extension only. null when not acceptable. */
export function safeTrackName(raw) {
  const name = basename(String(raw ?? "").replace(/\\/g, "/")).replace(/[^\w .,'&()+-]/g, "_").replace(/^[. ]+/, "").slice(0, 160).trim();
  return AUDIO.has(extname(name).toLowerCase()) && name.length > 4 ? name : null;
}

export function createMusic(env = {}) {
  const base = (env.NAVIDROME_URL ?? "http://127.0.0.1:4533").replace(/\/$/, "");
  const loginFile = env.NAVIDROME_LOGIN_FILE ?? join(env.DATA_DIR ?? ".", "..", "data-hub-runtime", "navidrome-login.json");
  const musicDir = env.MUSIC_DIR ?? join(homedir(), "Music");
  let login = null;
  const getLogin = async () => { if (!login) login = JSON.parse(await readFile(loginFile, "utf8")); return login; };
  const fail = (status, message) => Object.assign(new Error(message), { status });

  async function authParams(l) {
    const salt = randomBytes(6).toString("hex");
    return { u: l.user, t: createHash("md5").update(l.password + salt).digest("hex"), s: salt, v: "1.16.1", c: "desktop", f: "json" };
  }
  async function sub(path, params = {}, headers = {}, l = null) {
    const q = new URLSearchParams(); // Subsonic wants a repeated key (id=1&id=2) for lists
    for (const [k, v] of Object.entries({ ...(await authParams(l ?? (await getLogin()))), ...params })) for (const x of arr(v)) q.append(k, String(x));
    return fetch(`${base}/rest/${path}.view?${q}`, { headers, signal: AbortSignal.timeout(30000) });
  }
  async function subJson(path, params = {}, l = null) {
    const r = await sub(path, params, {}, l); if (!r.ok) throw fail(502, `Navidrome answered ${r.status}.`);
    const body = (await r.json())["subsonic-response"];
    if (body?.status !== "ok") throw fail(body?.error?.code === 40 ? 401 : 502, body?.error?.message ?? "Navidrome refused that.");
    return body;
  }
  async function setLogin(user, password) {
    user = String(user ?? "").trim(); password = String(password ?? "");
    if (!user || !password || user.length > 80 || password.length > 200) throw fail(400, "Send user and password.");
    try { await subJson("ping", {}, { user, password }); } catch (e) { throw fail(400, e.status === 401 ? "Navidrome didn't accept that login." : "Couldn't reach Navidrome."); }
    await mkdir(join(loginFile, ".."), { recursive: true, mode: 0o700 });
    await writeFile(loginFile + ".new", JSON.stringify({ user, password }), { mode: 0o600 }); await rename(loginFile + ".new", loginFile);
    login = { user, password };
  }

  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(body)); return true; };
  const readJson = async (req, max = 20000) => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > max) throw fail(413, "Too big."); c.push(x); } try { return JSON.parse(Buffer.concat(c).toString() || "{}"); } catch { throw fail(400, "Send valid JSON."); } };
  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const song = (s) => ({ id: s.id, title: s.title, artist: s.artist, album: s.album, albumId: s.albumId, track: s.track, duration: s.duration, art: s.coverArt, plays: s.playCount ?? 0, starred: !!s.starred, year: s.year });
  const album = (a) => ({ id: a.id, name: a.name ?? a.title, artist: a.artist, year: a.year, art: a.coverArt, songs: a.songCount, plays: a.playCount ?? 0, starred: !!a.starred });

  async function pipe(res, r) {
    const h = { "cache-control": "private, max-age=3600" };
    for (const k of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified"]) { const v = r.headers.get(k); if (v) h[k] = v; }
    res.writeHead(r.status, h);
    if (!r.body) return res.end();
    Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
  }

  async function upload(req, name) {
    const safe = safeTrackName(name); if (!safe) throw fail(400, "Audio files only (mp3, m4a, flac, ogg, opus, wav, aac).");
    const len = Number(req.headers["content-length"]); if (!(len > 0)) throw fail(411, "Send the file size."); if (len > MAX_UPLOAD) throw fail(413, "That file is over 300 MB.");
    const dir = join(musicDir, "Uploads"); await mkdir(dir, { recursive: true, mode: 0o755 });
    let final = safe, i = 1; while (await stat(join(dir, final)).then(() => true, () => false)) { const e = extname(safe); final = `${safe.slice(0, -e.length)} (${++i})${e}`; }
    const tmp = join(dir, `.${randomBytes(4).toString("hex")}.part`);
    let n = 0; req.on("data", (c) => { n += c.length; if (n > MAX_UPLOAD) req.destroy(); });
    await pipeline(req, createWriteStream(tmp, { mode: 0o644 }));
    await rename(tmp, join(dir, final));
    sub("startScan").catch(() => {}); // pick it up now instead of waiting for the 15-minute scan
    return { ok: true, name: final, bytes: n };
  }

  return async function handle(req, res) {
    const u = new URL(req.url, "http://x"), p = u.pathname;
    if (p !== "/local/music" && !p.startsWith("/local/music/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? ""); if (denied) return json(res, 403, { error: denied });
    try {
      if (req.method === "POST" && p === "/local/music/api/login") { const b = await readJson(req, 2000); await setLogin(b.user, b.password); return json(res, 200, { ok: true }); }
      if (req.method === "POST" && p === "/local/music/api/upload") return json(res, 200, await upload(req, u.searchParams.get("name")));
      if (req.method === "POST" && p === "/local/music/api/manage") {
        const b = await readJson(req), ids = arr(b.ids).filter((i) => ID.test(i)).slice(0, 200); let out = {};
        const need = () => { if (!ids.length) throw fail(400, "Send ids."); };
        if (b.action === "star" || b.action === "unstar") { need(); await subJson(b.action, { id: ids }); }
        else if (b.action === "scrobble") { need(); for (const id of ids.slice(0, 1)) await subJson("scrobble", { id, submission: b.now ? "false" : "true", time: String(Date.now()) }); }
        else if (b.action === "scan") await subJson("startScan");
        else if (b.action === "createPlaylist") { const name = String(b.name ?? "").trim().slice(0, 80); if (!name) throw fail(400, "Send name."); const r = await subJson("createPlaylist", { name, songId: ids }); out = { id: r.playlist?.id }; }
        else if (b.action === "addToPlaylist") { need(); if (!ID.test(b.playlist ?? "")) throw fail(400, "Bad playlist."); await subJson("updatePlaylist", { playlistId: b.playlist, songIdToAdd: ids }); }
        else if (b.action === "removeFromPlaylist") { if (!ID.test(b.playlist ?? "") || !Array.isArray(b.indexes)) throw fail(400, "Send playlist and indexes."); await subJson("updatePlaylist", { playlistId: b.playlist, songIndexToRemove: b.indexes.map(Number).filter((n) => n >= 0).slice(0, 200) }); }
        else if (b.action === "deletePlaylist") { if (!ID.test(b.playlist ?? "")) throw fail(400, "Bad playlist."); await subJson("deletePlaylist", { id: b.playlist }); }
        else throw fail(400, "Unknown action.");
        return json(res, 200, { ok: true, count: ids.length, ...out });
      }
      if (req.method !== "GET") return json(res, 405, { error: "Not allowed." });
      if (p === "/local/music") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(MUSIC_PAGE); return true; }
      if (p === "/local/music/api/status") {
        try { await getLogin(); } catch { return json(res, 200, { connected: false, reason: "nologin" }); }
        const s = (await subJson("getScanStatus")).scanStatus ?? {};
        return json(res, 200, { connected: true, songs: s.count ?? 0, scanning: !!s.scanning });
      }
      if (p === "/local/music/api/albums") {
        const page = Math.max(1, Number(u.searchParams.get("page")) || 1), size = 60, type = u.searchParams.get("type") ?? "alphabeticalByName";
        if (type === "starred") { const r = (await subJson("getStarred2")).starred2 ?? {}; return json(res, 200, { albums: arr(r.album).map(album), songs: arr(r.song).map(song), next: null }); }
        if (!["newest", "recent", "frequent", "alphabeticalByName", "random"].includes(type)) throw fail(400, "Bad list.");
        const r = (await subJson("getAlbumList2", { type, size, offset: (page - 1) * size })).albumList2 ?? {}, list = arr(r.album);
        return json(res, 200, { albums: list.map(album), next: list.length === size ? page + 1 : null });
      }
      let m = /^\/local\/music\/api\/album\/([\w.:-]{1,80})$/.exec(p);
      if (m) { const a = (await subJson("getAlbum", { id: m[1] })).album ?? {}; return json(res, 200, { ...album(a), songList: arr(a.song).map(song) }); }
      if (p === "/local/music/api/search") {
        const q = (u.searchParams.get("q") ?? "").trim().slice(0, 80); if (!q) return json(res, 200, { albums: [], songs: [] });
        const r = (await subJson("search3", { query: q, artistCount: 0, albumCount: 20, songCount: 40 })).searchResult3 ?? {};
        return json(res, 200, { albums: arr(r.album).map(album), songs: arr(r.song).map(song) });
      }
      if (p === "/local/music/api/playlists") return json(res, 200, { playlists: arr((await subJson("getPlaylists")).playlists?.playlist).map((l) => ({ id: l.id, name: l.name, songs: l.songCount })) });
      m = /^\/local\/music\/api\/playlist\/([\w.:-]{1,80})$/.exec(p);
      if (m) { const l = (await subJson("getPlaylist", { id: m[1] })).playlist ?? {}; return json(res, 200, { id: l.id, name: l.name, songList: arr(l.entry).map(song) }); }
      m = /^\/local\/music\/(art|stream)\/([\w.:-]{1,80})$/.exec(p);
      if (m) {
        const r = m[1] === "art" ? await sub("getCoverArt", { id: m[2], size: 400 }) : await sub("stream", { id: m[2], format: "raw" }, req.headers.range ? { range: req.headers.range } : {});
        if (!r.ok && r.status !== 206) return json(res, r.status === 404 ? 404 : 502, { error: `Navidrome answered ${r.status}.` });
        pipe(res, r); return true;
      }
      return json(res, 404, { error: "Not found." });
    } catch (e) {
      if (e.code === "ENOENT" && e.path === loginFile) return json(res, 401, { error: "nologin" });
      if (e.status) return json(res, e.status, { error: e.status === 401 ? "nologin" : e.message });
      if (env.MUSIC_DEBUG) console.error(e);
      return json(res, 502, { error: "Couldn't reach Navidrome." });
    }
  };
}
