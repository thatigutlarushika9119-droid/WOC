const CACHE_NAME = 'woc-cache-v17';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/config.js',
  './js/fighters.js',
  './js/game.js',
  './js/grassland.js',
  './js/network.js',
  './js/matchmaking-ui.js',
  './js/onboarding.js',
  './js/pwa.js',
  './js/ui.js',
  './assets/buildings/home.jpg',
  './assets/buildings/factory.jpg',
  './assets/fighters/man-lightning.jpg',
  './assets/fighters/man-red.jpg',
  './assets/fighters/man-shadow.jpg',
  './assets/fighters/man-ice.jpg',
  './assets/fighters/man-green.jpg',
  './assets/fighters/woman-lightning.jpg',
  './assets/fighters/woman-cosmic.jpg',
  './assets/fighters/woman-ice.jpg',
  './assets/fighters/woman-green.jpg',
  './assets/fighters/woman-red.jpg',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('.mp4')) return;
  if (url.pathname.includes('/api/')) return;

  // Network-first for HTML, CSS, JS, and manifest so app updates stay in sync
  const isCodeOrDoc =
    request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.webmanifest');

  if (isCodeOrDoc) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((hit) => hit || (request.mode === 'navigate' ? caches.match('./index.html') : undefined))
        )
    );
    return;
  }

  // Cache-first / stale-while-revalidate for static images & icons
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
