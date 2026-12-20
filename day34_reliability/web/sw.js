/* Cache only this build's public application shell, never API or user data. */
const PREFIX = 'day34-second-brain-shell-';
const CACHE = PREFIX + '__CACHE_VERSION__';
const PRECACHE = /*__PRECACHE__*/[];
const ASSETS = new Set(PRECACHE);
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache =>
  cache.addAll(PRECACHE.map(path => new Request(path, { cache: 'reload', credentials: 'omit' }))))));
self.addEventListener('message', event => {
  if (event.data === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => event.waitUntil((async () => {
  await Promise.all((await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate' || ASSETS.has(url.pathname)) {
    const path = request.mode === 'navigate' ? '/index.html' : url.pathname;
    event.respondWith(caches.open(CACHE).then(cache => cache.match(path)).then(cached => cached || fetch(request)));
  }
});
