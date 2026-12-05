// Caches the app files so it opens quickly; always tries the network first for fresh updates.
const CACHE = 'mill-audit-v1';
const FILES = ['./', 'index.html', 'app.css', 'js/config.js', 'js/store.js', 'js/wo.js', 'js/ocr.js', 'js/export.js', 'js/app.js', 'manifest.json', 'icon.svg'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
      return r;
    }).catch(() => caches.match(e.request))
  );
});
