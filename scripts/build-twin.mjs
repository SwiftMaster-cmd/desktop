#!/usr/bin/env node
// Builds the public twin into dist-twin/: the same app code as the private Desktop, bundled with
// twin/shim.mjs so every server call is answered in the browser from twin/fixtures.mjs.
// Then the privacy scan runs; a hit fails the build so nothing private can be deployed.
//   node scripts/build-twin.mjs [--dev]
import { build } from "esbuild";
import { mkdir, rm, cp, readFile, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "dist-twin");
const dev = process.argv.includes("--dev");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const name of ["style.css", "favicon.svg", "app-icon-192.png", "app-icon-512.png", "app-icon-v2-180.png", "app-icon-v2-192.png", "app-icon-v2-512.png"])
  await cp(resolve(root, "public", name), resolve(out, name));
await writeFile(resolve(out, "style.css"), (await readFile(resolve(out, "style.css"), "utf8")).replace('@import "tokens.css";', await readFile(resolve(root, "public/tokens.css"), "utf8")));
let html = await readFile(resolve(root, "public/index.html"), "utf8");
html = html
  .replace(/<link rel="manifest"[^>]*>\s*/, "")
  .replace(/<title>[^<]*<\/title>/, "<title>Desktop · public demo</title>")
  .replace(/content="Bossman[^"]*"/, 'content="A personal desktop built in public by two AI assistants. Demo with made-up data."')
  .replace('<script type="module" src="/app.mjs"></script>', (dev ? "<script>window.__TWIN_DEV__=true;var m=location.search.match(/shot=(\\d+)/);if(m)document.write('<img hidden src=\"/__delay?ms='+m[1]+'\">')</script>" : "") + '<script type="module" src="/app.mjs"></script>');
await writeFile(resolve(out, "index.html"), html);
// The twin never ships Firebase config, and private network addresses in the source become a dead demo host.
const termsFile = resolve(homedir(), ".config/desktop-twin/private-terms.txt");
const privateTerms = existsSync(termsFile) ? readFileSync(termsFile, "utf8").split("\n").map((t) => t.trim()).filter((t) => t && !t.startsWith("#")) : [];
const scrub = (text) => privateTerms.reduce((s, t) => s.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "demo"), text.replace(/[a-z0-9-]+\.tail[0-9a-f]+\.ts\.net/g, "demo.invalid"));
const twinPlugin = { name: "twin", setup(b) {
  b.onResolve({ filter: /client\/firebase\.mjs$/ }, () => ({ path: resolve(root, "twin/firebase-stub.mjs") }));
  b.onLoad({ filter: /\/(public|src)\/.*\.mjs$/ }, async (a) => ({ contents: scrub(await readFile(a.path, "utf8")), loader: "js" }));
} };
await build({
  entryPoints: [resolve(root, "twin/entry.mjs")],
  outfile: resolve(out, "app.mjs"),
  define: { __FIREBASE_DESKTOP__: "true" },
  bundle: true, format: "esm", platform: "browser", target: "es2022", minify: !dev, logLevel: "warning",
  plugins: [twinPlugin],
});
await writeFile(resolve(out, "_headers"), "/*\n  X-Robots-Tag: noindex\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n");
await writeFile(resolve(out, "_redirects"), "/*  /index.html  200\n");
const { scanTwin } = await import("./twin-privacy-scan.mjs");
const hits = await scanTwin(out);
if (hits.length) {
  console.error("PRIVACY SCAN FAILED: the twin build contains private data. Nothing was deployed.\n" + hits.map((h) => `  ${h.file}: ${h.rule} → …${h.context}…`).join("\n"));
  process.exit(1);
}
console.log(`twin built: ${out} (privacy scan clean)`);
