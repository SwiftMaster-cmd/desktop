import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const kit = readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../public/tokens.css", import.meta.url), "utf8");
const host = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");

test("Kit corners use design tokens (only hairline radii under 5px stay raw)", () => {
  const raw = [...kit.matchAll(/border-radius:(\d+(?:\.\d+)?)px(?=[;}"'])/g)].map((m) => Number(m[1])).filter((v) => v >= 5);
  assert.deepEqual(raw, []);
});

test("Kit tone colors are defined once and match tokens.css", () => {
  for (const [name, hex] of [["ok", "#3fbf7f"], ["warn", "#f0a030"], ["bad", "#ff6b5f"], ["ok-solid", "#2f9d63"], ["warn-solid", "#d08a18"], ["bad-solid", "#d4382c"]]) {
    assert.equal(kit.split(hex).length - 1, 1, `${hex} appears once in Kit`);
    assert.ok(kit.includes(`--tone-${name}:${hex}`) && tokens.includes(`--tone-${name}:${hex}`), name);
  }
});

test("Kit views receive the corner and text-size tokens from the page", () => {
  assert.match(host, /--r-\$\{n\}/); assert.match(host, /--fs-\$\{n\}/);
});
