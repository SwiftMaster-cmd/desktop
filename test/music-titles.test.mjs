import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { kitMain } = await import("../public/ct-kit.mjs");
const k = kitMain.toString();

test("song titles drop a repeated artist and move the producer credit out", () => {
  const a = k.indexOf("const reEsc"), b = k.indexOf("const get = ");
  const tidy = new Function(k.slice(a, b) + "; return tidy;")();
  const t = (title) => tidy({ title, artist: "Witt Lowry", album: "[Unknown Album]" });
  assert.equal(t("Witt Lowry - I Could Be (Prod. By Tido Vegas)").title, "I Could Be");
  assert.equal(t("Witt Lowry - I Could Be (Prod. By Tido Vegas)").credit, "Tido Vegas");
  assert.equal(t("Witt Lowry - Leave ft. Trippz Michaud (Prod. By Redhooknoodles)").title, "Leave ft. Trippz Michaud");
  assert.equal(t("Witt Lowry - My Mistake (feat. Trippz Michaud)").title, "My Mistake (feat. Trippz Michaud)");
  assert.equal(t("Lowry Lane").title, "Lowry Lane");
  assert.equal(t("Witt Lowry").title, "Witt Lowry");
  assert.equal(t("x").album, "");
});

test("long titles can't widen the player: text columns may shrink, and a title that still doesn't fit rolls", () => {
  assert.match(k, /\.k-mu-np \.t\{width:100%;min-width:0;display:grid;grid-template-columns:minmax\(0,1fr\) auto;/);
  assert.match(k, /grid-template-columns:48px minmax\(0,1fr\) auto auto auto;/);
  assert.match(k, /grid-template-columns:44px minmax\(0,1fr\) auto;/);
  assert.doesNotMatch(k, /grid-template-columns:(4[0-8]px|36px|128px) 1fr/);
  assert.match(k, /@keyframes k-mu-roll/);
  assert.match(k, /if \(!inner \|\| !el\.clientWidth\) return;/);
});
