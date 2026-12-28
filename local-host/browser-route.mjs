// /local/browser: the owner's window into the agent browser (agent-browser.mjs), so they can sign in to sites for Claude from
// the phone. Live screenshot, tap to click, type into the focused field. Owner-only (same guard as Codex). What is typed is sent
// straight to the page and never logged or kept.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { command as defaultCommand } from "./agent-browser.mjs";

const OPS = new Set(["open", "click", "down", "up", "type", "fill", "key", "scroll", "back", "reload", "fit"]);

export function createBrowserRoute({ accessCheck, command = defaultCommand } = {}) {
  let latest = { url: "", title: "", width: 0, height: 0, fields: [], at: 0 };
  const json = (res, s, v) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  return async function browserRoute(req, res) {
    const url = new URL(req.url, "http://local");
    if (url.pathname !== "/local/browser" && !url.pathname.startsWith("/local/browser/")) return false;
    const denied = accessCheck?.(req); if (denied) return json(res, 403, { error: denied }), true;
    const p = url.pathname;
    if (p === "/local/browser" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
      res.end(PAGE); return true;
    }
    try {
      // Live view (owner, Dec 28: "fluid, ms not seconds"): one long response that pushes a new JPEG the moment the page changes
      // (multipart/x-mixed-replace, which an <img> plays natively). Page details ride along in /api/state.
      if (p === "/local/browser/api/stream" && req.method === "GET") {
        res.writeHead(200, { "content-type": "multipart/x-mixed-replace; boundary=frame", "cache-control": "no-store", "x-accel-buffering": "no", connection: "keep-alive" });
        let open = true, last = ""; const until = Date.now() + 15 * 60e3;
        req.on("close", () => { open = false; }); res.on("close", () => { open = false; });
        while (open && Date.now() < until) {
          const t0 = Date.now();
          const out = await command("shot", { jpeg: true }).catch(() => null);
          if (out?.ok) {
            latest = { url: out.url ?? "", title: out.title ?? "", width: out.width, height: out.height, fields: out.fields ?? [], at: Date.now() };
            const tag = createHash("sha1").update(out.png).digest("base64url");
            if (tag !== last) { last = tag; const buf = Buffer.from(out.png, "base64");
              res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`); res.write(buf); res.write("\r\n"); }
          }
          await new Promise((r) => setTimeout(r, Math.max(15, 70 - (Date.now() - t0))));
        }
        res.end(); return true;
      }
      if (p === "/local/browser/api/state" && req.method === "GET") return json(res, 200, latest), true;
      if (p === "/local/browser/api/shot" && req.method === "GET") {
        const out = await command("shot", { jpeg: true });
        if (!out.ok) return json(res, 502, { error: out.error }), true;
        // Only send the picture when it changed (owner, Dec 28: "slow and laggy"): the phone asks every ~200ms with what it has.
        const tag = createHash("sha1").update(out.png).update(JSON.stringify(out.fields ?? [])).update(out.url ?? "").digest("base64url").slice(0, 20);
        if (req.headers["x-have"] === tag) { res.writeHead(204, { "cache-control": "no-store" }); res.end(); return true; }
        res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store", "x-page-url": encodeURI(out.url ?? ""), "x-page-title": encodeURIComponent(out.title ?? ""),
          "x-frame": tag, "x-view": `${out.width ?? 0}x${out.height ?? 0}`, "x-fields": encodeURIComponent(JSON.stringify(out.fields ?? [])) });
        res.end(Buffer.from(out.png, "base64")); return true;
      }
      const m = /^\/local\/browser\/api\/([a-z]+)$/.exec(p);
      if (m && req.method === "POST" && OPS.has(m[1])) {
        let body = ""; for await (const c of req) { body += c; if (body.length > 20000) return json(res, 413, { error: "Too large." }), true; }
        let args = {}; try { args = body ? JSON.parse(body) : {}; } catch { return json(res, 400, { error: "Send JSON." }), true; }
        const allowed = { open: ["url"], click: ["x", "y", "n", "text"], down: ["x", "y"], up: [], type: ["text"], fill: ["value", "hint"], key: ["key"], scroll: ["dy", "dx", "x", "y"], fit: ["width", "height", "scale"], back: [], reload: [] }[m[1]];
        const clean = Object.fromEntries(allowed.filter((k) => args[k] != null).map((k) => [k, args[k]]));
        const out = await command(m[1], clean);
        return json(res, out.ok ? 200 : 502, out.ok ? { ok: true, url: out.url, title: out.title } : { error: out.error }), true;
      }
    } catch (e) { return json(res, 502, { error: `Agent browser not reachable: ${e.message}` }), true; }
    return json(res, 404, { error: "Not found." }), true;
  };
}

// Same tokens and theme boot as the chat, so this window looks like the rest of Desktop.
const TOKENS = (() => { try { return readFileSync(new URL("../public/tokens.css", import.meta.url), "utf8").replace(/<\/style/gi, ""); } catch { return ""; } })();
const PAGE = (() => { try { return readFileSync(new URL("./browser-page.html", import.meta.url), "utf8").replace("/*TOKENS*/", () => TOKENS); } catch { return "<!doctype html><title>Claude's browser</title>Page missing."; } })();
