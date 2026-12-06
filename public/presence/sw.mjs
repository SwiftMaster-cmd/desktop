// Only public, data-free shell assets. Never intercept APIs, Auth or provider URLs.
const CACHE='presence-__PRESENCE_ASSET_VERSION__';
const SHELL=['/presence/','/presence/app.mjs','/presence/style.css','/presence/app.webmanifest','/app-icon-v2-192.png','/app-icon-v2-512.png'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
 const cache=await caches.open(CACHE);
 for(const path of SHELL){const response=await fetch(new Request(path,{cache:'reload',credentials:'same-origin'}));if(!response.ok||response.redirected)throw Error('Presence shell is not available.');await cache.put(path,response);}
 await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith('presence-')&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||url.origin!==self.location.origin||url.search||!SHELL.includes(url.pathname))return;
 event.respondWith(fetch(request).catch(async()=>{const cached=await (await caches.open(CACHE)).match(url.pathname);return cached??Response.error();}));
});
