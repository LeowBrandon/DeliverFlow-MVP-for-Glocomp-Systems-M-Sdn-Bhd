// Never cache capability links, delivery HTML, API responses or POD evidence.
const CACHE='deliverflow-driver-public-v1';
const ASSETS=['/pod/app.webmanifest','/pod/icon-192.png','/pod/icon-512.png'];
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('deliverflow-driver-public-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin) return;
  if(ASSETS.includes(url.pathname)&&!url.search){
    event.respondWith(caches.open(CACHE).then(async cache=>(await cache.match(event.request))||fetch(event.request)));
  }else if(event.request.mode==='navigate'&&url.pathname.startsWith('/pod/')){
    event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeliverFlow — Offline</title><h1>You are offline</h1><p>Reconnect and open your delivery link again. Deliveries and uploads require an Internet connection.</p></html>',{status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})));
  }
});
