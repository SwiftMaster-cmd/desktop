import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("chat music bridge only fetches music paths for sealed views", () => {
  const src = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
  const m = /const okPath = (\/\^\\\/local\\\/music.*\$\/);/.exec(src); assert.ok(m, "allowlist present");
  const okPath = eval(m[1]);
  for (const p of ["/local/music/api/status", "/local/music/api/search?q=neon%20fields", "/local/music/api/albums?type=recent", "/local/music/api/album/al-1", "/local/music/art/a1", "/local/music/stream/s_9"]) assert.ok(okPath.test(p), p);
  for (const p of ["/local/store", "/local/music/api/login", "/local/music/api/upload?name=x.mp3", "/local/music/api/manage", "/local/email/inbox", "/local/music/../store", "https://evil.example/local/music/api/status", "/local/music/stream/a/../../x"]) assert.ok(!okPath.test(p), p);
  assert.match(src, /\["star", "unstar", "scrobble"\]\.includes\(action\)/); // manage limited to these
});

test("kit.music exists and routes everything through the page", async () => {
  const { kitMain } = await import("../public/ct-kit.mjs");
  const k = kitMain.toString();
  assert.match(k, /music\(opts = \{\}\)/);
  assert.match(k, /parent\.postMessage\(\{ ctView: ID, music:/);
  assert.doesNotMatch(k.slice(k.indexOf("music(opts")), /fetch\(/); // sealed: no direct network
});
