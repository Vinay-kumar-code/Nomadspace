const cacheName = 'safarnama-offline-interface-v1';
const assetPath = /^\/assets\/[a-zA-Z0-9_.-]+\.(?:js|css|woff2)$/;
const brandAssets = ['/logo.svg', '/favicon.svg'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  if (event.data?.type !== 'save-journey-interface' || !Array.isArray(event.data.paths) || !event.ports.length) return;
  const port = event.ports[0];
  const assets = [...new Set(event.data.paths)].filter(path => typeof path === 'string' && assetPath.test(path)).slice(0, 80);
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = ['/', ...brandAssets, ...assets];
    await cache.addAll(requests);
    await Promise.all((await cache.keys()).filter(request => !requests.includes(new URL(request.url).pathname)).map(request => cache.delete(request)));
    port.postMessage(true);
  })().catch(() => port.postMessage(false)));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/media/')) {
    event.respondWith(fetch(request).catch(async () => (await caches.match('/', { cacheName })) || Response.error()));
  } else if (assetPath.test(url.pathname) || brandAssets.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => (await caches.match(request, { cacheName })) || Response.error()));
  }
});
