// Local host for Bossman's Desktop: runs the built worker (desktop/dist/server/index.js)
// on Node with a filesystem-backed stand-in for the R2 BUCKET and a fixed local identity.
// Usage: node serve.mjs   (PORT, HOST, LOCAL_USER, BUCKET_DIR optional)
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Code lives in the repo (desktop/local-host); private data (.env, bucket, conversation list) stays
// outside git in DESKTOP_DATA (default: the sibling desktop-local folder).
const dataDir = resolve(process.env.DESKTOP_DATA ?? join(here, "../../desktop-local"));
const workerPath = resolve(here, "../dist/server/index.js");
const bucketDir = resolve(process.env.BUCKET_DIR ?? join(dataDir, "bucket"));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const localUser = process.env.LOCAL_USER ?? "local-owner";

const fileFor = (key) => {
  const p = resolve(bucketDir, ...String(key).split("/").map(encodeURIComponent));
  if (!p.startsWith(bucketDir + sep)) throw new Error("bad key");
  return p;
};
const etagOf = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 32);

function wrap(key, buf) {
  const etag = etagOf(buf);
  return {
    key, etag, httpEtag: `"${etag}"`, size: buf.length,
    text: async () => buf.toString("utf8"),
    json: async () => JSON.parse(buf.toString("utf8")),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
  };
}
async function load(key) {
  try { return await readFile(fileFor(key)); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
function conditionOk(onlyIf, current) {
  if (!onlyIf) return true;
  const h = onlyIf instanceof Headers ? onlyIf : null;
  const noneMatch = h ? h.get("If-None-Match") : onlyIf.etagDoesNotMatch;
  const match = h ? h.get("If-Match") : onlyIf.etagMatches;
  const cur = current ? etagOf(current) : null;
  const strip = (v) => String(v).replace(/^W\//, "").replace(/"/g, "");
  if (noneMatch === "*" && current) return false;
  if (noneMatch && noneMatch !== "*" && cur === strip(noneMatch)) return false;
  if (match && (!cur || (match !== "*" && cur !== strip(match)))) return false;
  return true;
}
const locks = new Map();
async function serial(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => {}));
  return next;
}
async function walk(dir) {
  let out = [];
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, d.name);
    out = out.concat(d.isDirectory() ? await walk(p) : [p]);
  }
  return out;
}
const BUCKET = {
  async get(key, opts) {
    const buf = await load(key);
    if (!buf) return null;
    return conditionOk(opts?.onlyIf, buf) ? wrap(key, buf) : null;
  },
  async head(key) { const buf = await load(key); return buf ? wrap(key, buf) : null; },
  async put(key, value, opts) {
    return serial(key, async () => {
      const current = await load(key);
      if (!conditionOk(opts?.onlyIf, current)) return null;
      let buf;
      if (value == null) buf = Buffer.alloc(0);
      else if (typeof value === "string") buf = Buffer.from(value);
      else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) buf = Buffer.from(value.buffer ?? value, value.byteOffset ?? 0, value.byteLength);
      else buf = Buffer.from(await new Response(value).arrayBuffer());
      const f = fileFor(key);
      await mkdir(dirname(f), { recursive: true });
      await writeFile(f + ".tmp", buf);
      await (await import("node:fs/promises")).rename(f + ".tmp", f);
      return wrap(key, buf);
    });
  },
  async delete(keys) {
    for (const k of [].concat(keys)) await rm(fileFor(k), { force: true });
  },
  async list({ prefix = "", limit = 1000, cursor } = {}) {
    const keys = (await walk(bucketDir))
      .filter((p) => !p.endsWith(".tmp"))
      .map((p) => relative(bucketDir, p).split(sep).map(decodeURIComponent).join("/"))
      .filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const page = keys.slice(start, start + limit);
    const objects = await Promise.all(page.map(async (k) => wrap(k, await load(k))));
    const truncated = start + limit < keys.length;
    return { objects, truncated, cursor: truncated ? String(start + limit) : undefined, delimitedPrefixes: [] };
  },
};

// Optional secrets from desktop-local/.env (KEY=VALUE lines), e.g. AI_ENCRYPTION_KEY.
const env = { BUCKET };
try {
  for (const line of (await readFile(join(dataDir, ".env"), "utf8")).split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2];
  }
} catch {}

// Requests arriving through a Cloudflare tunnel carry cf-ray / cf-connecting-ip. Those must
// present a valid Cloudflare Access JWT (CF_ACCESS_TEAM + CF_ACCESS_AUD in .env), otherwise
// they are refused, so the fixed local identity is never handed to the public internet.
const { createPublicKey, verify: verifySig } = await import("node:crypto");
let certCache = { at: 0, keys: [] };
async function accessKeys() {
  if (Date.now() - certCache.at < 3600_000 && certCache.keys.length) return certCache.keys;
  const r = await fetch(`https://${env.CF_ACCESS_TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("Access certs unavailable");
  certCache = { at: Date.now(), keys: (await r.json()).keys ?? [] };
  return certCache.keys;
}
async function accessUser(jwt) {
  if (!jwt || !env.CF_ACCESS_TEAM || !env.CF_ACCESS_AUD) return null;
  const [h, p, s] = jwt.split(".");
  if (!s) return null;
  const header = JSON.parse(Buffer.from(h, "base64url"));
  const payload = JSON.parse(Buffer.from(p, "base64url"));
  if (header.alg !== "RS256") return null;
  const jwk = (await accessKeys()).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const ok = verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
  const aud = [].concat(payload.aud);
  if (!ok || !aud.includes(env.CF_ACCESS_AUD) || payload.exp * 1000 < Date.now()) return null;
  if (env.CF_ACCESS_EMAIL && payload.email?.toLowerCase() !== env.CF_ACCESS_EMAIL.toLowerCase()) return null;
  return payload.email ?? payload.sub;
}

await mkdir(bucketDir, { recursive: true });
const { createLocalTools } = await import("./local-tools.mjs");
const localTools = createLocalTools({ ...env, DATA_DIR: dataDir });
const { createCodexTools } = await import("./codex-tools.mjs");
const codexTools = createCodexTools({ ...env, DATA_DIR: dataDir });
process.once("exit", () => codexTools.close());
const { createCoop } = await import("./coop.mjs");
// The owner's Tailscale login: from .env, else asked from tailscale itself (never hard-coded in the repo).
let ownerLogin = String(env.OWNER_TAILSCALE_LOGIN ?? process.env.OWNER_TAILSCALE_LOGIN ?? "").toLowerCase();
if (!ownerLogin) try {
  const { execFileSync } = await import("node:child_process");
  const st = JSON.parse(execFileSync("tailscale", ["status", "--json"], { encoding: "utf8", timeout: 5000 }));
  ownerLogin = String(st.User?.[String(st.Self?.UserID)]?.LoginName ?? "").toLowerCase();
} catch (e) { console.warn("co-op: could not read the owner's Tailscale login; guests stay disabled", e.message); }
const coop = createCoop({ dataDir, ownerLogin });
const worker = (await import(pathToFileURL(workerPath).href)).default;

createServer(async (req, res) => {
  try {
    if (coop.wall(req, res)) return; // guests never get past this line except into /coop
    if (await codexTools(req, res)) return;
    if (await localTools(req, res)) return;
    const viaCloudflare = Boolean(req.headers["cf-ray"] || req.headers["cf-connecting-ip"]);
    if (viaCloudflare && !(await accessUser(req.headers["cf-access-jwt-assertion"]).catch(() => null))) {
      console.log("refused tunnel request without valid Cloudflare Access login:", req.method, req.url.split("?")[0]);
      res.writeHead(403, { "content-type": "text/plain" });
      return res.end("This desktop requires a Cloudflare Access login.");
    }
    if (await coop.handle(req, res)) return;
    // Devices listed in PRESENCE_IPS (Tailscale IPs; default: the Pixel) open Presence at "/".
    // "/?desktop" still opens the full Desktop on those devices.
    const clientIp = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
    const presenceIps = (env.PRESENCE_IPS ?? "100.93.155.42").split(",").map((s) => s.trim());
    if (req.method === "GET" && req.url === "/" && !viaCloudflare && presenceIps.includes(clientIp)) {
      res.writeHead(302, { location: "/presence/", "cache-control": "no-store" });
      return res.end();
    }
    if (process.env.DEBUG_IP && req.url === "/") console.log("client ip:", clientIp || "(direct)");
    const proto = viaCloudflare || req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const url = `${proto}://${req.headers["x-forwarded-host"] ?? req.headers.host ?? `${host}:${port}`}${req.url}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, [].concat(v).join(", "));
    headers.delete("oai-authenticated-user-id");
    headers.set("oai-authenticated-user-id", localUser);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks);
    const response = await worker.fetch(new Request(url, { method: req.method, headers, body }), env, { waitUntil() {}, passThroughOnException() {} });
    const out = {};
    response.headers.forEach((v, k) => { out[k] = v; });
    res.writeHead(response.status, out);
    if (response.body && req.method !== "HEAD") for await (const c of response.body) res.write(c);
    res.end();
    if (req.url.startsWith("/api/")) console.log(req.method, req.url.split("?")[0], response.status);
  } catch (e) {
    console.error(req.method, req.url, e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
    res.end("Local host error");
  }
}).listen(port, host, () => console.log(`Bossman's Desktop (worker build) on http://${host}:${port}  bucket: ${bucketDir}`));
