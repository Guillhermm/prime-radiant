import { SHELL_CACHE, DATA_CACHE, shellUrls, routeFor, staleCaches, networkFirst, shellResponse } from './src/sw-lib.js';

const scope = self.registration.scope;

// No skipWaiting on install: the page decides when to switch (see src/pwa.js). cache: 'reload' keeps
// the HTTP cache from handing a new version stale files.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(shellUrls(scope).map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys()).filter((n) => staleCaches([n]).length).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const route = routeFor(event.request, scope);
  const deps = (name) => caches.open(name).then((cache) => ({ cache, fetch: (r) => fetch(r), waitUntil: (p) => { try { event.waitUntil(p); } catch { /* event already settled */ } } }));
  if (route === 'network-first') event.respondWith(deps(DATA_CACHE).then((d) => networkFirst(event.request, d)));
  else if (route === 'shell') event.respondWith(deps(SHELL_CACHE).then((d) => shellResponse(event.request, d)));
  // 'network-only' and 'bypass': no respondWith, the browser fetches as usual and nothing is stored.
});
