import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");

test("view frames can't push the chat sideways on iPhone (iOS sizes iframes to their content)", () => {
  assert.match(css, /\.ct-view-frame \{display:block;width:1px;min-width:100%;max-width:100%;/);
  assert.match(css, /\.ct-music-dock \.ct-view-frame\{width:1px;min-width:100%;max-width:100%;/);
  assert.match(css, /\.ct-view,\.ct-music-dock\{overflow-x:clip\}/);
  assert.match(kit, /html:has\(\.k-mu\),html:has\(\.k-mu\) body\{overflow-x:hidden;/);
});

test("music player has the bubbly pass: sliding tab pill, spinning mini cover while playing, reduced-motion respected", () => {
  assert.match(kit, /\.k-mu-seg:has\(\[data-t=upload\]\.on\)::before\{transform:translateX\(100%\)\}/);
  assert.match(kit, /\.k-mu\.playing \.k-mu-mini \.k-mu-cov\{animation-play-state:running\}/);
  assert.match(kit, /root\.classList\.add\("playing"\)/);
  assert.match(kit, /prefers-reduced-motion:reduce\)\{\.k-mu \*\{animation:none!important/);
});
