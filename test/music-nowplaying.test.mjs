import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const page = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");

test("the chat player tells the phone's lock screen the song and offers next/previous instead of ±10s", () => {
  for (const src of [kit, page]) {
    assert.match(src, /new MediaMetadata\(\{ title:/);
    assert.match(src, /\["nexttrack", "next"\], \["previoustrack", "prev"\]/);
    assert.match(src, /for \(const k of \["seekforward", "seekbackward"\]\) try \{ ms\.setActionHandler\(k, null\)/);
  }
  assert.match(kit, /nowPlaying\(s\);\n\s+try \{ const u = await blobUrl/); // set before the download, so it shows at once
  assert.match(page, /if \(e\.data\.musicMeta\) \{ pageNowPlaying\(f, e\.data\.musicMeta\)/);
  assert.ok(page.includes(".test(m.art || \"\") ? m.art : \"\""), "cover id is checked before it goes in a URL");
});
