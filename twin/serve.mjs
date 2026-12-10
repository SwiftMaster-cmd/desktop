#!/usr/bin/env node
// Local preview of dist-twin/ on :4600. Logs calls the fixtures don't answer yet (dev builds only).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist-twin");
const port = Number(process.env.PORT || 4600);
const types = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
http.createServer((req, res) => {
  if (process.env.TWIN_LOG) console.log(req.method, req.url);
  if (req.url === "/__miss") { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { console.log("MISS", b); res.end(); }); return; }
  if (req.url.startsWith("/__delay")) { setTimeout(() => { res.writeHead(200, { "content-type": "image/gif" }); res.end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64")); }, Number(new URL(req.url, "http://x").searchParams.get("ms")) || 1000); return; }
  let p = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) p = path.join(dir, "index.html");
  res.writeHead(200, { "content-type": types[path.extname(p)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(p).pipe(res);
}).listen(port, () => console.log(`twin preview http://localhost:${port}`));
