/**
 * Service worker: keeps the website itself available offline. Scores are not cached here; the app
 * stores the last scorecard in IndexedDB, so it always knows how old it is.
 * __FILES__ and __VERSION__ are filled in by vite.config.js at build time.
 */
const CACHE = 'krikbuzz-__VERSION__';
const FILES = __FILES__;
const PAGE_TIMEOUT_MS = 3000;
const SAME = { ignoreVary: true }; // some hosts add "Vary: Origin", which would hide our own saved files

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('krikbuzz-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') event.respondWith(page(request));
  else event.respondWith(caches.match(request, SAME).then((hit) => hit ?? fetch(request)));
});

/** Network first, so a new release shows at once; the saved page when offline or very slow. */
async function page(request) {
  const saved = await caches.match('/', SAME);
  if (!saved) return fetch(request);
  const slow = new Promise((resolve) => { setTimeout(resolve, PAGE_TIMEOUT_MS, saved); });
  const live = fetch(request).then((res) => (res.ok ? res : saved), () => saved);
  return Promise.race([live, slow]);
}
