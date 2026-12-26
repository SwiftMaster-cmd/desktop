#!/usr/bin/env node
// Chat-side music helper (Navidrome through the Desktop's /local/music). Prints JSON, with small inline cover art so a kit view can show it.
//   node scripts/music.mjs status
//   node scripts/music.mjs list [--type recent|frequent|newest|starred|random|alphabeticalByName] [--page n] [--n 12] [--thumbs]
//   node scripts/music.mjs search "words" [--n 12] [--thumbs]
//   node scripts/music.mjs album <id>            songs of one album (ids go into <audio src="/local/music/stream/ID"> in a kit view)
//   node scripts/music.mjs playlists | playlist <id>
//   node scripts/music.mjs do <star|unstar|scrobble|scan|createPlaylist|addToPlaylist|removeFromPlaylist|deletePlaylist> '{"ids":[...],...}'
//   node scripts/music.mjs add <file...>         upload audio files from this laptop into ~/Music/Uploads
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`, H = { origin: base, "sec-fetch-site": "same-origin", "content-type": "application/json" };
const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf("--" + k); return i < 0 ? d : rest[i + 1]; };
const get = async (p) => { const r = await fetch(base + p, { headers: H }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.status); return r; };
const thumbs = async (items, key = "art") => rest.includes("--thumbs") && Promise.all(items.map(async (a) => { if (!a[key]) return; try { const b = Buffer.from(await (await get("/local/music/art/" + encodeURIComponent(a[key]))).arrayBuffer()); a.thumb = "data:image/jpeg;base64," + b.toString("base64"); } catch {} }));
try {
  if (cmd === "status") console.log(JSON.stringify(await (await get("/local/music/api/status")).json()));
  else if (cmd === "list") {
    const p = new URLSearchParams({ type: arg("type", "recent"), page: arg("page", "1") }), j = await (await get("/local/music/api/albums?" + p)).json();
    j.albums = j.albums.slice(0, Number(arg("n", "12"))); await thumbs(j.albums); console.log(JSON.stringify(j));
  } else if (cmd === "search") {
    const j = await (await get("/local/music/api/search?q=" + encodeURIComponent(rest[0] ?? ""))).json(), n = Number(arg("n", "12"));
    j.albums = j.albums.slice(0, n); j.songs = j.songs.slice(0, n); await thumbs(j.albums); console.log(JSON.stringify(j));
  } else if (cmd === "album") console.log(JSON.stringify(await (await get("/local/music/api/album/" + encodeURIComponent(rest[0] ?? ""))).json()));
  else if (cmd === "playlists") console.log(JSON.stringify(await (await get("/local/music/api/playlists")).json()));
  else if (cmd === "playlist") console.log(JSON.stringify(await (await get("/local/music/api/playlist/" + encodeURIComponent(rest[0] ?? ""))).json()));
  else if (cmd === "do") {
    const r = await fetch(base + "/local/music/api/manage", { method: "POST", headers: H, body: JSON.stringify({ action: rest[0], ...JSON.parse(rest[1] ?? "{}") }) });
    console.log(JSON.stringify(await r.json()));
  } else if (cmd === "add") {
    const out = [];
    for (const f of rest) {
      try {
        const size = (await stat(f)).size, r = await fetch(base + "/local/music/api/upload?name=" + encodeURIComponent(basename(f).replace(/^[0-9a-f]{8}-/, "")), { method: "POST", headers: { ...H, "content-type": "application/octet-stream", "content-length": String(size) }, body: await readFile(f) });
        out.push({ file: f, ...(await r.json()) });
      } catch (e) { out.push({ file: f, error: e.message }); }
    }
    console.log(JSON.stringify(out));
  } else console.log("usage: status|list|search|album|playlists|playlist|do|add");
} catch (e) { console.log(JSON.stringify({ error: e.message })); process.exitCode = 1; }
