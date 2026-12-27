import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const page = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");

test("music is always in the header island: quiet when idle, song + play/pause while on, cover only while an assistant works", () => {
  assert.match(page, /island\.append\(mu, pg, menu\);/);
  assert.match(page, /mu\.dataset\.s = muNow\.title \? \(muNow\.state === 'playing' \? 'playing' : 'paused'\) : 'idle';/);
  assert.match(css, /\.ct-isl-mu\{max-width:40px;opacity:1\}/);
  assert.match(css, /\.ct-island\.is-busy \.ct-isl-mu:not\(\[data-s=idle\]\)\{max-width:76px\}/);
});

test("tapping the island drops the player down or tucks it back; the player tucks into the island", () => {
  assert.match(page, /addEventListener\('ct-music-toggle', \(\) => \{/);
  assert.match(page, /if \(claudePane\.offsetParent && !document\.querySelector\('\.ct-music-dock'\)\) dockMusic\(\{ open: true \}\)/); // one dock across chats
  assert.match(page, /musicDock = el\("div", `ct-view ct-music-dock\$\{o\.open \? "" : " is-tucked"\}`\)/);
  assert.match(css, /\.ct-music-dock\.is-tucked\{visibility:hidden;height:0!important;/);
  assert.match(kit, /if \(c\.op === "open"\) return unfold\(\); if \(c\.op === "collapse"\) return tuck\(\);/);
  assert.match(kit, /parent\.postMessage\(\{ ctView: ID, musicDock: "tuck" \}, "\*"\)/);
});
