import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("the docked music player sits at the top of the chat, not above the message box", () => {
  const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const rule = /\.ct-music-dock\{([^}]*)\}/.exec(css)[1];
  assert.match(rule, /position:absolute/);
  assert.match(rule, /(^|;)top:6px/);
  assert.doesNotMatch(rule, /bottom:/);
});
