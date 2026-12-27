import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const page = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");

test("songs and covers are kept on the phone for good: served from storage first, stored after the first download", () => {
  assert.match(page, /const MUSIC_KEEP = "ct-music-keep-v1";/);
  assert.match(page, /let x = keep \? await box\(\)\.then\(\(c\) => c\.match\(path\)\)/);
  assert.match(page, /if \(x\.ok && keep\) \{ const copy = x\.clone\(\); box\(\)\.then\(\(c\) => c\.put\(path, copy\)\)/);
  assert.match(page, /navigator\.storage\?\.persist\?\.\(\)/);
});

test("library lists fall back to the stored copy when the laptop can't be reached", () => {
  assert.match(page, /\.catch\(async \(\) => \{ const hit = lists \? await box\(\)\.then\(\(c\) => c\.match\(path\)\)/);
});

test("the player knows what's on the phone and can download the whole library", () => {
  assert.match(kit, /call\(\{ op: "stored" \}\)\.then\(\(r\) => \{ for \(const id of r\.data\?\.ids \|\| \[\]\) saved\.add\(id\)/);
  assert.match(kit, /await call\(\{ op: "save", path: `\/local\/music\/stream\/\$\{x\.id\}` \}\)/);
  assert.match(kit, /data-a="dlall"/);
});
