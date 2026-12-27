import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");

test("a dropped song download is retried 3 times before the player gives up", () => {
  assert.match(kit, /const fetchSong = async \(id\) => \{ let last; for \(const wait of \[0, 1200, 3500\]\)/);
  assert.match(kit, /const song = \(id\) => \{ if \(!songs\.has\(id\)\) \{ const pr = fetchSong\(id\);/);
});

test("a song that still can't download shows on the player (no stacking notes) and retries on tap, on screen again, or back online", () => {
  assert.doesNotMatch(kit, /kit\.note\(`Couldn't play: /);
  assert.match(kit, /const msg = "Connection dropped · tap play to retry"/);
  assert.match(kit, /addEventListener\("online", retry\)/);
  assert.match(kit, /if \(a === "pp"\) \{ if \(stall \|\| !audio\.src\) return go\(/);
});
