#!/usr/bin/env node
// Blocks a twin deploy if the build contains anything private. Generic rules live here; personal words
// (names, places, stores) live only on this laptop in ~/.config/desktop-twin/private-terms.txt, one per
// line, so the list itself is never published.
//   node scripts/twin-privacy-scan.mjs [dir]
import { readdir, readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, extname } from "node:path";
import { homedir } from "node:os";

const generic = [
  ["email address", /[A-Za-z0-9._%+-]+@(?!example\.(com|org)|demo\.|users\.noreply)[A-Za-z0-9-]+\.(com|net|org|io|me|app|dev|co)\b/g],
  ["home folder path", /\/home\/[a-z][a-z0-9_-]*\//g],
  ["private vault path", /~\/Vault|\/Vault\//g],
  ["API key", /\b(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{35}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,})\b/g],
  ["bearer token", /Bearer\s+[A-Za-z0-9._-]{24,}/g],
  ["phone number", /(?<![\d.])\(?\b[2-9]\d{2}\)?[-. ][2-9]\d{2}[-. ]\d{4}\b/g],
  ["tailscale address", /\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b|\.ts\.net\b/g],
  ["private LAN address", /\b192\.168\.\d{1,3}\.\d{1,3}\b/g],
];
const termsFile = join(homedir(), ".config/desktop-twin/private-terms.txt");
const personal = () => existsSync(termsFile)
  ? readFileSync(termsFile, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#"))
      .map((t) => ["private term", new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")])
  : [];

async function* files(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p); else if (![".png", ".ico", ".jpg", ".webp"].includes(extname(p))) yield p;
  }
}

export async function scanTwin(dir) {
  const rules = [...generic, ...personal()];
  const hits = existsSync(termsFile) ? [] : [{ file: termsFile, rule: "missing private-terms list", context: "create it before deploying" }];
  for await (const f of files(dir)) {
    const text = await readFile(f, "utf8");
    for (const [rule, re] of rules) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        hits.push({ file: f.slice(dir.length + 1), rule, context: text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, " ") });
        if (hits.length > 200) return hits;
      }
    }
  }
  return hits;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const hits = await scanTwin(resolve(process.argv[2] || "dist-twin"));
  for (const h of hits) console.log(`${h.file}: ${h.rule} → …${h.context}…`);
  console.log(hits.length ? `${hits.length} hit(s)` : "clean");
  process.exit(hits.length ? 1 : 0);
}
