// Design tokens ratchet: corners and text sizes come from public/tokens.css. New one-off values must not creep back in.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const css = fs.readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
const tokens = fs.readFileSync(new URL("../public/tokens.css", import.meta.url), "utf8");
const decl = (prop) => [...css.matchAll(new RegExp(prop + String.raw`:\s*([^;}{]+?)\s*(?=[;}])`, "g"))].map((m) => m[1]);
test("style.css loads the tokens first", () => assert.match(css, /^@import "tokens\.css";/));
test("corners use the 4 corner tokens (raw px/rem only where a token can't express it)", () => {
  const raw = decl("border-radius").filter((v) => /\d(px|rem)/.test(v));
  assert.ok(raw.length <= 0, "raw corner sizes: " + raw.join(" | "));
});
test("text sizes use the type scale (one-off rem/px sizes may only go down)", () => {
  const raw = decl("font-size").filter((v) => /^\.?\d*\.?\d+(px|rem)(!important)?$/.test(v));
  assert.ok(raw.length <= 7, "raw text sizes: " + raw.join(" | "));
});
test("theme colors are defined once, in tokens.css", () => {
  for (const v of ["--canvas", "--surface", "--text", "--muted", "--border", "--action", "--tint", "--ok", "--warn", "--bad"]) {
    assert.match(tokens, new RegExp(v + ":"), v + " missing from tokens.css");
    assert.doesNotMatch(css, new RegExp(String.raw`(^|\n):root[^{]*\{[^}]*` + v + ":"), v + " redefined on :root in style.css");
  }
});
