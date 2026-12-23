/* Keeps the app working with no connection. */
var V = 'studymap-1798012456';
var SHELL = ["./", "index.html", "config.js", "web-sd.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png", "fonts/bricolage.woff2", "fonts/fonts.css", "fonts/plex-mono-400.woff2", "fonts/plex-mono-500.woff2", "fonts/plex-sans-400.woff2", "fonts/plex-sans-500.woff2", "fonts/plex-sans-600.woff2"];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(V).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== V; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  var stable = /\/(fonts|icons)\//.test(u.pathname);
  if (stable) {   // never changes: answer from the cache first
    e.respondWith(caches.match(r).then(function (hit) { return hit || fetch(r).then(function (res) { var c = res.clone(); caches.open(V).then(function (x) { x.put(r, c); }); return res; }); }));
    return;
  }
  // the page and its scripts: use the newest copy when online, the saved one when not
  e.respondWith(fetch(r).then(function (res) {
    var c = res.clone(); caches.open(V).then(function (x) { x.put(r.mode === 'navigate' ? 'index.html' : r, c); });
    return res;
  }).catch(function () {
    return caches.match(r.mode === 'navigate' ? 'index.html' : r, { ignoreSearch: true }).then(function (hit) { return hit || caches.match('index.html'); });
  }));
});
