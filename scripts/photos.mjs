#!/usr/bin/env node
// Chat-side photo helper. Prints JSON, with small inline thumbnails so a kit view can show them.
//   node scripts/photos.mjs list [--type IMAGE|VIDEO] [--q name] [--album id] [--page n] [--n 12] [--thumbs]
//   node scripts/photos.mjs albums
//   node scripts/photos.mjs do <favorite|archive|trash|createAlbum|addToAlbum|removeFromAlbum|describe> '{"ids":[...],...}'
const base = `http://127.0.0.1:${process.env.PORT ?? 3000}`, H = { origin: base, "sec-fetch-site": "same-origin", "content-type": "application/json" };
const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf("--" + k); return i < 0 ? d : rest[i + 1]; };
const get = async (p) => { const r = await fetch(base + p, { headers: H }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.status); return r; };
if (cmd === "list") {
  const p = new URLSearchParams({ page: arg("page", "1") }); for (const k of ["type", "q", "album"]) if (arg(k)) p.set(k, arg(k));
  const j = await (await get("/local/photos/api/assets?" + p)).json(), n = Number(arg("n", "12")), items = j.items.slice(0, n);
  if (rest.includes("--thumbs")) await Promise.all(items.map(async (a) => { const b = Buffer.from(await (await get("/local/photos/thumb/" + a.id)).arrayBuffer()); a.thumb = "data:image/webp;base64," + b.toString("base64"); }));
  console.log(JSON.stringify({ items, next: j.next }));
} else if (cmd === "albums") console.log(JSON.stringify(await (await get("/local/photos/api/albums")).json()));
else if (cmd === "do") {
  const body = JSON.parse(rest[1] ?? "{}"); const r = await fetch(base + "/local/photos/api/manage", { method: "POST", headers: H, body: JSON.stringify({ action: rest[0], ...body }) });
  console.log(JSON.stringify(await r.json()));
} else console.log("usage: list|albums|do");
