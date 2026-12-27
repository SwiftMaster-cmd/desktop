import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("'play music' and similar generic asks shuffle the library on the page instead of searching for an artist called 'music'", () => {
  const src = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
  const rx = eval(/if \((\/\^\(some \|my .*?\/i)\.test\(q\)\)/.exec(src)[1]);
  for (const q of ["music", "some music", "my music", "songs", "something", "anything", "music please"]) assert.ok(rx.test(q), q);
  for (const q of ["witt", "music man", "the weeknd"]) assert.ok(!rx.test(q), q);
  assert.match(src, /if \(op === "play"\) op = "shuffle"; q = "";/);
});
