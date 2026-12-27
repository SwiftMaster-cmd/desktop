import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const kit = readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const term = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
test("docked player never animates layout: frame height jumps, morph uses clip/transform", () => {
  assert.match(css, /\.ct-music-dock \.ct-view-frame\{transition:opacity \.2s!important\}/);
  assert.match(term, /if \(musicDock\?\.contains\(f\)\) \{ const to = .*dockMorph\(from, to\); return; \}/);
  assert.match(term, /clipPath: up \?/);
  assert.doesNotMatch(css.match(/\.ct-music-dock:not\(\.is-tucked\)\{[^}]*\}/)[0], /transition:/);
});
test("dim layer fades on its own and tapping it shrinks back to the pill", () => {
  assert.match(css, /\.ct-music-scrim\{[^}]*transition:opacity/);
  assert.match(term, /musicScrim\.onclick = \(\) => [^;]*op: "slim"/);
});
test("player preloads tucked so the first tap is instant; pill has no backdrop blur or double pop", () => {
  assert.match(term, /dockMusic\(\{\}\); \}; \(window\.requestIdleCallback/);
  assert.match(kit, /\.k-mu\.compact \.k-mu-mini\{[^}]*animation:none!important;backdrop-filter:none!important/);
});
