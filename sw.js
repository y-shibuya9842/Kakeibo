const CACHE='kakeibo-v4';
const ASSETS=['./','./index.html','./style.css?v=3','./config.js?v=2','./app.js?v=3','./manifest.json','./icons/icon-192.png','./icons/icon-512.png','./icons/icon-180.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('kakeibo-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(e.request.method!=='GET'||url.origin!==self.location.origin)return;
  // ネットワーク優先で更新を受け取る。Supabase の応答はキャッシュしない。
  e.respondWith(fetch(e.request).then(response=>{
    if(response.ok&&ASSETS.some(asset=>new URL(asset,self.registration.scope).href===url.href)){
      const copy=response.clone(); return caches.open(CACHE).then(cache=>cache.put(e.request,copy)).catch(()=>{}).then(()=>response);
    }
    return response;
  }).catch(()=>caches.match(e.request)));
});
