// VERSION y ASSETS los inyecta vite.config.ts al construir.
/* global VERSION, ASSETS */
const CACHE = `peak-pace-${VERSION}`;

self.addEventListener('install', (e) => {
  // cache: 'reload' → baja todo de la red, no del caché HTTP (que podría tener una versión vieja).
  const requests = ASSETS.map((url) => new Request(url, { cache: 'reload' }));
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // HTML: primero la red, para ver siempre el último deploy; sin conexión, el shell precacheado.
  // ponytail: con red muy lenta espera al fetch; agregar timeout si molesta.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('./')));
    return;
  }
  // Lo demás tiene el hash o ?v= en la URL: caché primero.
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
