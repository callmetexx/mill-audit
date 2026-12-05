// Caches the app files so it opens quickly; always tries the network first for fresh updates.
// App files are re-checked with GitHub on every open (cache: 'no-cache'), so a new upload
// shows up the next time the app is opened instead of after GitHub's 10-minute cache.
const CACHE = 'mill-audit-v2';
const FILES = ['./', 'index.html', 'app.css', 'js/config.js', 'js/store.js', 'js/wo.js', 'js/ocr.js', 'js/export.js', 'js/app.js', 'manifest.json', 'icon.svg'];
self.addEventListener('install', e => {
  self.skipWaiting(); // take over right away instead of waiting for every tab to close
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))).catch(() => {}));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const own = new URL(req.url).origin === self.location.origin;
  e.respondWith(
    (own ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(req)).then(r => {
      // 'opaque' = the PDF/Excel/OCR tools from the code site; their status is hidden but they're fine to keep for offline
      if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: own }))
  );
});
