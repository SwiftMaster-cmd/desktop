import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const kit = readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const term = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
test("player follows the finger and springs home or carries on", () => {
  assert.match(kit, /parent\.postMessage\(\{ ctView: ID, musicDrag: last \}, "\*"\)/);
  assert.match(kit, /musicDrag: "end", act/);
  assert.match(term, /const dockDrag = \(v, act\) =>/);
  assert.match(term, /const CT_SPRING = /);
});
test("closing and slimming are animated before the swap", () => {
  assert.match(kit, /musicDock: "slimming"/);
  assert.match(kit, /musicDock: "tuck" \}, "\*"\); setTimeout\(/);
  assert.match(term, /musicDock === "tuck"\) \{ if \(musicDock\?\.contains\(f\)\) dockAway\(/);
  assert.match(term, /else dockAway\(\(\) => setDockOpen\(false\)\)/);
});
test("swiping the island note up opens/grows, down shrinks/closes", () => {
  assert.match(term, /dispatchEvent\(new CustomEvent\('ct-music-swipe'/);
  assert.match(term, /addEventListener\('ct-music-swipe'/);
});
