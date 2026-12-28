import { build } from "esbuild";
import { mkdir, rm, cp, readFile, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {createHash} from 'node:crypto';
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, ".openai"), { recursive: true });
for (const name of ["index.html", "style.css", "favicon.svg", "app.webmanifest", "app-icon-192.png", "app-icon-512.png", "app-icon-v2-180.png", "app-icon-v2-192.png", "app-icon-v2-512.png", "giphy-powered.png", "notify-sw.js"])
  await cp(resolve(root, "public", name), resolve(dist, name));
// Design tokens live in public/tokens.css; the built style.css carries them inline (one file, no extra request, same cache version).
await writeFile(resolve(dist, "style.css"), (await readFile(resolve(dist, "style.css"), "utf8")).replace('@import "tokens.css";', await readFile(resolve(root, "public/tokens.css"), "utf8")));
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
await mkdir(resolve(dist,'games'),{recursive:true});
await cp(resolve(root,'public/games/cold-case.html'),resolve(dist,'games/cold-case.html'));
await mkdir(resolve(dist,'presence'),{recursive:true});
for(const name of ['index.html','style.css','app.webmanifest','sw.mjs'])await cp(resolve(root,'public/presence',name),resolve(dist,'presence',name));
await build({entryPoints:[resolve(root,'public/presence/app.mjs')],outfile:resolve(dist,'presence/app.mjs'),bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true});
const shellVersion=createHash('sha256');
for(const name of ['index.html','style.css','app.mjs'])shellVersion.update(await readFile(resolve(dist,'presence',name)));

await writeFile(resolve(dist,'presence/sw.mjs'),(await readFile(resolve(dist,'presence/sw.mjs'),'utf8')).replace('__PRESENCE_ASSET_VERSION__',shellVersion.digest('hex').slice(0,20)));
const assets = {};
for (const [path, type] of [["index.html", "text/html; charset=utf-8"], ["app.mjs", "text/javascript; charset=utf-8"], ["style.css", "text/css; charset=utf-8"], ["favicon.svg", "image/svg+xml"], ["app.webmanifest", "application/manifest+json"], ["app-icon-192.png", "image/png"], ["app-icon-512.png", "image/png"],["app-icon-v2-180.png", "image/png"],["app-icon-v2-192.png", "image/png"],["app-icon-v2-512.png", "image/png"],["giphy-powered.png", "image/png"],["notify-sw.js", "text/javascript; charset=utf-8"],['presence/index.html','text/html; charset=utf-8'],['presence/app.mjs','text/javascript; charset=utf-8'],['presence/style.css','text/css; charset=utf-8'],['presence/sw.mjs','text/javascript; charset=utf-8'],['presence/app.webmanifest','application/manifest+json'],['games/cold-case.html','text/html; charset=utf-8']])
  assets[`/${path}`] = { body: await readFile(resolve(dist, path), type === "image/png" ? "base64" : "utf8"), type, binary: type === "image/png" };
await mkdir(resolve(dist, "server"), { recursive: true });
await build({
  stdin: { contents: `import {handlePresenceChat} from "./worker/presence-chat.mjs";
    import {handleDataHub} from "./worker/data-hub.mjs";
    import {handleOnePay} from "./worker/onepay.mjs";
    import {handleHeartbeat,handleConnectedHeartbeat} from "./worker/intelligence-heartbeat.mjs";
    import { tools as desktopTools, handleDesktop } from "./worker/desktop.mjs";
    import { handleCompositions } from "./worker/compositions.mjs";
    import { handleUIRegistry } from "./worker/ui-registry.mjs";
    import { handleSystemReport } from "./worker/system-report.mjs";
    import { handleDevelopment } from "./worker/development.mjs";
    import { handleAI } from "./worker/ai.mjs";
    import { handleIntelligence } from "./worker/intelligence.mjs";
    import { handleContext } from "./worker/living-context.mjs";
    import { handleFoundations } from "./worker/foundations.mjs";
    import { handleICloud } from "./worker/icloud.mjs";
    import {integrationSnapshot,discoverSchema} from "./src/integration.mjs";
    const assets = ${JSON.stringify(assets)};
    export default { async fetch(request, env) {
      const path = new URL(request.url).pathname;
      if (path === "/api/data-hub") return handleDataHub(request);
      if (path === "/api/onepay") return handleOnePay(request);
      if (path === "/api/intelligence-heartbeat/verify") return handleConnectedHeartbeat(request,env,handleDesktop);
      if (path === "/api/intelligence-heartbeat") return handleHeartbeat(request,env,desktopTools);
      if (path === "/api/compositions") return handleCompositions(request,env,desktopTools);
      if (path === "/api/integration/ui") return handleUIRegistry(request,desktopTools);
      if (["/api/integration", "/api/integration/schema"].includes(path)) {
        if(request.method!=="GET")return new Response("Method not allowed",{status:405});
        return Response.json(path.endsWith("/schema")?discoverSchema(desktopTools,new URL(request.url).searchParams.get("tool")):integrationSnapshot(desktopTools),{headers:{"Cache-Control":"private, no-store"}});
      }
      if (path === "/api/development") return handleDevelopment(request,env,desktopTools);
      if (path === "/api/ai/chat") return handlePresenceChat(request,env);
      if (path.startsWith("/api/ai")) return handleAI(request,env);
      if (path === "/api/intelligence") return handleIntelligence(request,env);
      if (path === "/api/context") return handleContext(request,env);
      if (path.startsWith("/api/foundations")) return handleFoundations(request, env);
      if (path === "/api/system-report") return handleSystemReport(request, env);
      if (path.startsWith("/api/icloud")) return handleICloud(request, env);
      if (path === "/mcp" || path === "/api/chatgpt-link") return handleDesktop(request, env);
      const asset = assets[path === "/" ? "/index.html" : ["/presence","/presence/"].includes(path) ? "/presence/index.html" : path];
      if (!asset) return new Response("Not found", {status:404});
      if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", {status:405});
      return new Response(request.method === "HEAD" ? null : asset.binary ? Uint8Array.from(atob(asset.body), c => c.charCodeAt(0)) : asset.body, { headers: {"Content-Type":asset.type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"} });
    }};`, resolveDir: root, sourcefile: "site-worker.mjs" },
  outfile: resolve(dist, "server/index.js"), bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true,
});
console.log("Built Firebase desktop with its ChatGPT tools.");
// Publication is last: an invalid or interrupted build cannot request an automatic refresh.
const { validateSite } = await import('./validate-site.mjs');
await validateSite(root);
const { publishCompletedBuild } = await import('../local-host/auto-refresh.mjs');
await publishCompletedBuild(dist);
const { scheduleReload } = await import('./schedule-reload.mjs');
const refresh = await scheduleReload({ root });
console.log('Automatic refresh: ' + refresh.state + (refresh.reason ? ' (' + refresh.reason + ')' : ''));
