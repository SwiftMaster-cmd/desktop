#!/usr/bin/env node
// Photo search with a vetting layer. Immich smart search ranks candidates; this builds a numbered contact sheet
// so Claude can LOOK at them and keep only the real matches before showing the user.
//   node scripts/photo-find.mjs "trees" [--n 30] [--type IMAGE|VIDEO]
// Writes /tmp/sheet/<slug>.png (read it) and /tmp/sheet/<slug>.json (candidate [id, date] in sheet order).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const argv = process.argv.slice(2), query = argv[0];
const opt = (k, d) => { const i = argv.indexOf("--" + k); return i < 0 ? d : argv[i + 1]; };
if (!query) { console.log('usage: photo-find.mjs "query" [--n 30] [--type IMAGE]'); process.exit(1); }
const n = Math.min(Number(opt("n", "30")), 60), type = opt("type", "IMAGE");
const keyFile = process.env.IMMICH_KEY_FILE ?? join(import.meta.dirname, "..", "..", "data-hub-runtime", "immich-view-key.json");
const key = JSON.parse(readFileSync(keyFile, "utf8")).apiKey;
const r = await fetch("http://127.0.0.1:2283/api/search/smart", { method: "POST", headers: { "x-api-key": key, "content-type": "application/json" }, body: JSON.stringify({ query, size: n, type }) });
if (!r.ok) { console.log("Immich answered " + r.status); process.exit(1); }
const items = (await r.json()).assets?.items ?? [];
const slug = query.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "q";
mkdirSync("/tmp/sheet", { recursive: true });
writeFileSync(`/tmp/sheet/${slug}.json`, JSON.stringify(items.map((x) => [x.id, (x.localDateTime ?? "").slice(0, 10)])));
const rows = Math.ceil(items.length / 6);
const html = `<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(6,200px);gap:3px">` + items.map((x, i) =>
  `<div style="position:relative;width:200px;height:200px"><img src="http://localhost:3000/local/photos/thumb/${x.id}" style="width:200px;height:200px;object-fit:cover"><b style="position:absolute;left:4px;top:2px;color:#ff0;font:bold 22px sans-serif;text-shadow:0 0 4px #000">${i + 1}</b></div>`).join("");
writeFileSync(`/tmp/sheet/${slug}.html`, html);
try { execFileSync("firefox", ["--headless", "--screenshot", `/tmp/sheet/${slug}.png`, `--window-size=1220,${rows * 203 + 20}`, `file:///tmp/sheet/${slug}.html`], { stdio: "ignore", timeout: 90000 }); } catch {}
console.log(JSON.stringify({ sheet: `/tmp/sheet/${slug}.png`, candidates: `/tmp/sheet/${slug}.json`, count: items.length }));
