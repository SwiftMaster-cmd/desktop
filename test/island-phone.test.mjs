import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");

test("on phones the header island stays visible and carries the music (pager/menu stay hidden there)", () => {
  assert.doesNotMatch(css, /@media \(pointer:coarse\)\{\.ct-island:not\(:has\(> \.ct-switch-btn\)\)\{display:none\}\}/);
  assert.match(css, /\.ct-island:not\(:has\(> \.ct-switch-btn\)\)>:not\(\.ct-isl-mu\):not\(\.ct-menu-touch\)\{display:none\}/);
});

test("while typing, the header stays if a song is on (only the status line hides)", () => {
  assert.match(css, /#claude-screen:has\(\.ct-compose:focus-within\) \.ct-dock:not\(:has\(\.ct-isl-mu:not\(\[data-s=idle\]\)\) \)\{display:none\}/);
  assert.match(css, /#claude-screen:has\(\.ct-compose:focus-within\) \.ct-dock \.ct-dock-status\{display:none\}/);
});
