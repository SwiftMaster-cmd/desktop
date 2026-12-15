import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DOOR_MODULES } from "../local-host/guest-door.mjs";

const pub = join(dirname(fileURLToPath(import.meta.url)), "../public");

test("guest door serves every module the guest chat imports", async () => {
  const seen = new Set(), queue = ["people-chat.mjs"];
  while (queue.length) {
    const name = queue.shift(); if (seen.has(name)) continue; seen.add(name);
    const src = await readFile(join(pub, name), "utf8");
    for (const m of src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+["']\.\/([^"']+)["']/g)) queue.push(m[1]);
    for (const m of src.matchAll(/import\(\s*["']\.\/([^"']+)["']\s*\)/g)) queue.push(m[1]);
  }
  for (const name of seen) assert.ok(DOOR_MODULES.includes(name), `${name} is imported by the guest chat but not served at /door/${name}`);
});
