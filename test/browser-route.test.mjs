import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserRoute } from "../local-host/browser-route.mjs";

const res = () => ({ status: 0, headers: {}, body: "", writeHead(s, h) { this.status = s; this.headers = h ?? {}; }, end(b) { this.body = b ?? ""; } });
const req = (method, url, body, headers = {}) => { const r = (async function* () { if (body) yield JSON.stringify(body); })(); return Object.assign(r, { method, url, headers }); };

test("browser window: owner-only, proxies allowed ops with only their fields, serves the shot as an image", async () => {
  const calls = [];
  const command = async (op, args) => { calls.push([op, args]); return op === "shot" ? { ok: true, png: Buffer.from("png").toString("base64"), url: "https://a.com/x", title: "A" } : { ok: true, url: "https://a.com", title: "A" }; };
  const route = createBrowserRoute({ accessCheck: (r) => (r.headers.guest ? "Local access only." : null), command });
  let r = res(); assert.equal(await route(req("GET", "/local/browser", null, { guest: 1 }), r), true); assert.equal(r.status, 403);
  r = res(); await route(req("GET", "/local/browser"), r); assert.equal(r.status, 200); assert.match(r.body, /Claude's browser/);
  r = res(); await route(req("GET", "/local/browser/api/shot"), r); assert.equal(r.headers["content-type"], "image/jpeg"); assert.equal(String(r.body), "png");
  const tag = r.headers["x-frame"]; assert.ok(tag, "frame tag sent");
  r = res(); await route(req("GET", "/local/browser/api/shot", null, { "x-have": tag }), r); assert.equal(r.status, 204, "unchanged frame is not re-sent");
  r = res(); await route(req("POST", "/local/browser/api/type", { text: "hunter2", evil: "x" }), r); assert.equal(r.status, 200);
  assert.deepEqual(calls.at(-1), ["type", { text: "hunter2" }]);
  assert.ok(!r.body.includes("hunter2"), "typed text is never echoed back");
  r = res(); await route(req("POST", "/local/browser/api/down", { x: 5, y: 6, text: "no" }), r); assert.equal(r.status, 200);
  assert.deepEqual(calls.at(-1), ["down", { x: 5, y: 6 }], "press-and-hold starts with only a point");
  r = res(); await route(req("POST", "/local/browser/api/up", { x: 1 }), r); assert.deepEqual(calls.at(-1), ["up", {}]);
  r = res(); await route(req("GET", "/local/browser"), r); assert.match(r.body, /--r-xl/, "page uses the chat design tokens"); assert.match(r.body, /Back to chat/);
  r = res(); await route(req("POST", "/local/browser/api/eval", { js: "1" }), r); assert.equal(r.status, 404);
  assert.equal(await route(req("GET", "/local/other"), res()), false);
});
