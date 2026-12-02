import assert from "node:assert/strict";
import { readFile as read, stat as info } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
export async function validateSite(root = resolve(dirname(fileURLToPath(import.meta.url)), "..")) {
const readFile = (path, encoding) => read(resolve(root, path), encoding);
const stat = path => info(resolve(root, path));
const manifest = JSON.parse(await readFile(".openai/hosting.json", "utf8"));
assert.ok(manifest.capabilities.includes("mcp"));
assert.equal(manifest.r2, "BUCKET");
assert.ok((await stat("dist/server/index.js")).isFile());
const html = await readFile("dist/index.html", "utf8");
assert.ok(html.includes('src="/app.mjs"'));
assert.ok(html.includes('id="email"'));
for (const file of [
  "app.mjs",
  "style.css",
  "favicon.svg",
  ".openai/hosting.json",
])
  assert.ok((await stat(`dist/${file}`)).isFile());
const app = await readFile("dist/app.mjs", "utf8");
assert.ok(
  app.includes("desktop-6562f"),
  "bundle contains the selected Firebase project",
);
assert.ok(
  !app.includes("node:sqlite"),
  "bundle has no Node-only database dependency",
);
console.log("Static site and Firebase bundle validated.");

}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await validateSite();
