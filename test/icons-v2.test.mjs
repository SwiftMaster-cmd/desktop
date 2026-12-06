import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url));
const png = (f) => { const b = read(f); assert.equal(b.subarray(1, 4).toString(), "PNG"); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
test("versioned orb icons exist at their sizes", () => {
  assert.deepEqual(png("app-icon-v2-180.png"), [180, 180]);
  assert.deepEqual(png("app-icon-v2-192.png"), [192, 192]);
  assert.deepEqual(png("app-icon-v2-512.png"), [512, 512]);
});
test("every manifest and touch icon points at an existing v2 icon", () => {
  for (const f of ["app.webmanifest", "presence/app.webmanifest"]) for (const i of JSON.parse(read(f)).icons) { assert.match(i.src, /app-icon-v2-/, f); read(i.src.slice(1)); }
  for (const f of ["index.html", "presence/index.html"]) assert.match(read(f).toString(), /apple-touch-icon" href="\/app-icon-v2-180\.png"/, f);
});
