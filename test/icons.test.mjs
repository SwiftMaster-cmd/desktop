import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const png = (f) => { const b = readFileSync(new URL(`../public/${f}`, import.meta.url)); assert.equal(b.subarray(1, 4).toString(), "PNG"); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
test("app icons are real PNGs at their declared sizes", () => {
  assert.deepEqual(png("app-icon-192.png"), [192, 192]);
  assert.deepEqual(png("app-icon-512.png"), [512, 512]);
});
test("manifest and favicon agree with the black theme", () => {
  const m = JSON.parse(readFileSync(new URL("../public/app.webmanifest", import.meta.url), "utf8"));
  assert.equal(m.theme_color, "#000000"); assert.equal(m.background_color, "#000000");
  assert.match(readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8"), /<svg[^>]*viewBox="0 0 1024 1024"/);
});
