import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const kit = readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const term = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
test("island note opens a slim pill, which grows into the full player", () => {
  assert.match(term, /op: open \? 'slim' : 'collapse'/);
  assert.match(kit, /if \(c\.op === "slim"\) return slimDown\(\);/);
  assert.match(kit, /musicDock: "big"/);
  assert.match(kit, /musicDock: "slim"/);
  assert.match(term, /musicDock\.classList\.toggle\("is-big", e\.data\.musicDock === "big"\)/);
});
test("slim pill works with nothing playing (resume last or shuffle) and swipes", () => {
  assert.match(kit, /mini\.classList\.add\("idle"\)/);
  assert.match(kit, /data-a="ipp"/);
  assert.match(kit, /kit\.store\("music-last"\)/);
  assert.match(kit, /on === "mini" && dy < -28\) unfold\(\)/);
});
test("phones: player rises from the bottom note with a spring that isn't cancelled", () => {
  assert.match(css, /@media \(pointer:coarse\)\{\.ct-music-dock\{top:auto;bottom:calc\(var\(--ct-compose-h/);
  assert.match(css, /animation:ct-mu-pop [^;]*!important/);
  assert.match(css, /\.ct-music-dock\.is-big\{--surface-dock:var\(--surface[^}]*var\(--dock-scrim\)/);
});
