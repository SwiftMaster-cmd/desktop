// Standard Web Push (RFC 8030/8291/8292) with no dependencies: VAPID signing + aes128gcm payload
// encryption using node:crypto. The VAPID key pair is generated on this laptop and kept in the
// private data folder (mode 600) — it is never in the repo, logs or responses (only the public half).
import { createECDH, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, hkdfSync, createCipheriv } from "node:crypto";
import { readFile, writeFile, mkdir, link, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";

export const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const fromB64u = (s) => Buffer.from(String(s), "base64url");

// Load or create the laptop's VAPID key pair. Returns { publicKey (b64url raw 65 bytes), privateKey (KeyObject) }.
export async function loadVapid(file) {
  try {
    const { jwk } = JSON.parse(await readFile(file, "utf8"));
    const privateKey = createPrivateKey({ key: jwk, format: "jwk" });
    return { privateKey, publicKey: rawPublic(privateKey) };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // Exclusive create: if another process made the key first, use theirs (one key per laptop).
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ jwk: privateKey.export({ format: "jwk" }), createdAt: new Date().toISOString() }), { mode: 0o600 });
  try { await link(tmp, file); } catch (e) { if (e.code !== "EEXIST") throw e; await unlink(tmp).catch(() => {}); return loadVapid(file); }
  await unlink(tmp).catch(() => {});
  return { privateKey, publicKey: rawPublic(privateKey) };
}
function rawPublic(privateKey) {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  return b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]));
}

// VAPID JWT (ES256) for the push service's origin.
export function vapidHeader(endpoint, vapid, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: vapid.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.publicKey}`;
}

// RFC 8291 aes128gcm: one record, sender key in the header.
export function encryptPayload(payload, { p256dh, auth }, { salt = randomBytes(16), ecdh = null } = {}) {
  const uaPublic = fromB64u(p256dh), authSecret = fromB64u(auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw Object.assign(new Error("Invalid push subscription keys."), { status: 400 });
  if (!ecdh) { ecdh = createECDH("prime256v1"); ecdh.generateKeys(); }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// Send one push. Resolves { status, ok, gone } — gone means the subscription expired (404/410).
export async function sendPush(subscription, payload, { vapid, subject, ttl = 3600, urgency = "high", fetchImpl = fetch } = {}) {
  const body = encryptPayload(JSON.stringify(payload), subscription.keys ?? {});
  const res = await fetchImpl(subscription.endpoint, {
    method: "POST",
    headers: { TTL: String(ttl), Urgency: urgency, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: vapidHeader(subscription.endpoint, vapid, subject) },
    body,
  });
  return { status: res.status, ok: res.status >= 200 && res.status < 300, gone: res.status === 404 || res.status === 410 };
}
