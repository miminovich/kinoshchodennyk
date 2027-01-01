// Кешує лише файли самого застосунку. Запити до TMDB та OMDb сюди не потрапляють.
const CACHE = 'kino-v30';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'news.js', 'search.js', 'awards.js', 'oscars.json', 'festivals.json', 'import.js', 'manifest.webmanifest', 'icons/icon_192.png',
  'fonts/rubik-cyrillic-wght-normal.woff2', 'fonts/rubik-latin-wght-normal.woff2'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k.startsWith('kino-') && k !== CACHE).map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // no-cache: завжди питаємо сервер про нову версію, інакше оновлення запізнюються.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
