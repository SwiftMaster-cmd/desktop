import { build } from "esbuild";
import { mkdir, rm, cp, readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, ".openai"), { recursive: true });
for (const name of ["index.html", "style.css", "favicon.svg"])
  await cp(resolve(root, "public", name), resolve(dist, name));
await cp(
  resolve(root, ".openai/hosting.json"),
  resolve(dist, ".openai/hosting.json"),
);
await build({
  entryPoints: [resolve(root, "public/app.mjs")],
  outfile: resolve(dist, "app.mjs"),
  define: { __FIREBASE_DESKTOP__: "true" },
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  logLevel: "info",
});
const assets = {};
for (const [path, type] of [["index.html", "text/html; charset=utf-8"], ["app.mjs", "text/javascript; charset=utf-8"], ["style.css", "text/css; charset=utf-8"], ["favicon.svg", "image/svg+xml"]])
  assets[`/${path}`] = { body: await readFile(resolve(dist, path), "utf8"), type };
await mkdir(resolve(dist, "server"), { recursive: true });
await build({
  stdin: { contents: `import { handleDesktop } from "./worker/desktop.mjs";
    const assets = ${JSON.stringify(assets)};
    export default { async fetch(request, env) {
      const path = new URL(request.url).pathname;
      if (path === "/mcp" || path === "/api/chatgpt-link") return handleDesktop(request, env);
      const asset = assets[path === "/" ? "/index.html" : path];
      if (!asset) return new Response("Not found", {status:404});
      if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", {status:405});
      return new Response(request.method === "HEAD" ? null : asset.body, { headers: {"Content-Type":asset.type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"} });
    }};`, resolveDir: root, sourcefile: "site-worker.mjs" },
  outfile: resolve(dist, "server/index.js"), bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true,
});
console.log("Built Firebase desktop with its ChatGPT tools.");
