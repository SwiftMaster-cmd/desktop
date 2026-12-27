import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");

test("the player only scrolls up and down; album/playlist rows still swipe sideways; the seek bar drags", () => {
  assert.match(kit, /html:has\(\.k-mu\),html:has\(\.k-mu\) body,\.k-mu\{touch-action:pan-y;overflow-x:clip\}/);
  assert.match(kit, /\.k-mu-shelf,\.k-mu-pls\{touch-action:pan-x pan-y\}\.k-mu-seek input\{touch-action:none\}/);
});
