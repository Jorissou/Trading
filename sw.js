var CACHE='trading-v19';
var FILES=['./','index.html','config.js','manifest.json','icon-trading-192.png','icon-trading-512.png','apple-touch-icon-trading.png','badge-trading.png'];
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(FILES)}).then(function(){return self.skipWaiting()}))});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf('trading-')===0&&k!==CACHE}).map(function(k){return caches.delete(k)}))}).then(function(){return self.clients.claim()}))});
self.addEventListener('fetch',function(e){
  var u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  // réseau d'abord (toujours la dernière version), cache en secours hors connexion
  // cache:'no-cache' : on redemande toujours au serveur s'il y a une nouvelle version (sinon le navigateur garde l'ancienne jusqu'à 10 min)
  e.respondWith(fetch(e.request,{cache:'no-cache'}).then(function(r){var c=r.clone();caches.open(CACHE).then(function(x){x.put(e.request,c)});return r}).catch(function(){return caches.match(e.request).then(function(m){return m||caches.match('index.html')})}));
});
// Alertes envoyées par Supabase (grosse annonce, résumé du matin)
self.addEventListener('push',function(e){
  var d={};try{d=e.data?e.data.json():{}}catch(x){d={body:e.data?e.data.text():''}}
  e.waitUntil(self.registration.showNotification(d.title||'Trading',{body:d.body||'',icon:'icon-trading-192.png',badge:'badge-trading.png',tag:d.tag||'trading',renotify:true,requireInteraction:/^🔴/.test(d.title||''),data:{url:'./?vue=desk'}}));
});
self.addEventListener('notificationclick',function(e){
  e.notification.close();
  var url=new URL((e.notification.data&&e.notification.data.url)||'./',self.registration.scope).href;
  e.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(function(ws){
    for(var i=0;i<ws.length;i++){if(ws[i].url.indexOf(self.registration.scope)===0&&'focus' in ws[i]){ws[i].navigate(url);return ws[i].focus()}}
    return clients.openWindow(url);
  }));
});
