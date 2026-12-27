import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const page = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");

test("only one song plays at a time: a player that starts pauses every other player on the page", () => {
  assert.match(page, /musicMeta\?\.state === "playing"\) for \(const o of viewFrames\.values\(\)\) if \(o !== f && o\.isConnected\) o\.contentWindow\?\.postMessage\(\{ ctMusicCmd: \{ op: "pause" \} \}/);
});

test("music replies loaded from history don't start playing again; only live replies and the dock autoplay", () => {
  assert.match(page, /window\.__VIEW_LIVE=\$\{Date\.now\(\) < liveViews \|\| v\.classList\.contains\("ct-music-dock"\)\}/);
  assert.match(page, /liveViews = Infinity;[^\n]*\n\s+await consumeChatStream/);
  assert.match(kit, /\(opts\.play != null \|\| opts\.shuffle\) && window\.__VIEW_LIVE !== false\) runQuick/);
});

test("the next 10 songs download ahead, one after another, and shuffle is a real reordered queue", () => {
  assert.match(kit, /const AHEAD = 10, KEEP = AHEAD \+ 3/);
  assert.match(kit, /for \(const id of ahead\(\)\) \{ if \(t !== warmTok\) return; await song\(id\)/);
  assert.match(kit, /const nextIdx = \(\) => at \+ 1;/);
  assert.doesNotMatch(kit, /Math\.random\(\) \* \(queue\.length - 1\)/);
});

test("now playing scrolls up into Up next and playlists; the page lets views save a playlist but never delete one", () => {
  assert.match(kit, /<div class="k-mu-sc"><div class="k-mu-npm">/);
  assert.match(kit, /<div class="k-mu-q"><div class="k-mu-h">Up next/);
  assert.match(page, /\["star", "unstar", "scrobble"\]\.includes\(action\) && !\["createPlaylist", "addToPlaylist"\]\.includes\(action\)/);
  assert.doesNotMatch(page, /"deletePlaylist"\]\.includes|"removeFromPlaylist"\]\.includes/);
});
