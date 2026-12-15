// GIPHY proxy for People rooms. The API key stays on this laptop (~/Vault/giphy.json); browsers — including guests
// from the public door — only ever see GIF ids and media URLs. Tries `apiKey`, falls back to `previousApiKey` on 401/403.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

const ID = /^[A-Za-z0-9]{1,80}$/;
const MEDIA = /^https:\/\/media\d*\.giphy\.com\//;
const pick = (g) => {
  const im = g?.images ?? {}, full = im.fixed_width ?? im.downsized ?? im.original ?? {}, still = im.fixed_width_still ?? im.downsized_still ?? {};
  const url = String(full.webp || full.url || ""), previewUrl = String(still.url || ""), id = String(g?.id ?? "");
  if (!ID.test(id) || !MEDIA.test(url)) return null;
  return { id, title: String(g.title ?? "").slice(0, 120), url, previewUrl: MEDIA.test(previewUrl) ? previewUrl : url, width: Number(full.width) || 0, height: Number(full.height) || 0 };
};

export function createGiphy({ keyFile = join(homedir(), "Vault", "giphy.json"), fetchImpl = (...a) => fetch(...a), rating = "pg-13", ttlMs = 10 * 60e3, now = () => Date.now() } = {}) {
  let keys = null, keysAt = 0;
  const cache = new Map();
  async function loadKeys() {
    if (keys && now() - keysAt < 60e3) return keys;
    try { const j = JSON.parse(await readFile(keyFile, "utf8")); keys = [j.apiKey, j.previousApiKey].filter((k) => typeof k === "string" && /^[A-Za-z0-9]{16,64}$/.test(k)); }
    catch { keys = []; }
    keysAt = now(); return keys;
  }
  async function call(path, params) {
    const hit = cache.get(path + "?" + params); if (hit && now() - hit.at < ttlMs) return hit.data;
    const list = await loadKeys(); if (!list.length) throw Object.assign(new Error("GIFs aren't connected yet."), { status: 503 });
    for (const key of list) {
      const r = await fetchImpl(`https://api.giphy.com/v1/gifs${path}?${params}&api_key=${key}`, { signal: AbortSignal.timeout(8000) });
      if (r.status === 401 || r.status === 403) continue;
      if (!r.ok) throw Object.assign(new Error("GIPHY is unavailable right now."), { status: 502 });
      const data = ((await r.json()).data ?? []);
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      cache.set(path + "?" + params, { at: now(), data }); return data;
    }
    throw Object.assign(new Error("GIPHY rejected the key."), { status: 503 });
  }
  return {
    async config() { return { configured: (await loadKeys()).length > 0 }; },
    async search(q) {
      const term = String(q ?? "").trim().slice(0, 100);
      const data = term ? await call("/search", new URLSearchParams({ q: term, limit: "24", rating, lang: "en" })) : await call("/trending", new URLSearchParams({ limit: "24", rating }));
      return { gifs: (Array.isArray(data) ? data : []).map(pick).filter(Boolean) };
    },
    async resolve(ids) {
      const list = [...new Set((ids ?? []).map(String).filter((id) => ID.test(id)))].slice(0, 25);
      if (!list.length) return { gifs: [] };
      const data = await call("", new URLSearchParams({ ids: list.join(",") }));
      return { gifs: (Array.isArray(data) ? data : []).map(pick).filter(Boolean) };
    },
  };
}
