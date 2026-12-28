/* MyGym Diary Standalone — Pure Offline-First Service Worker (Zero Server / Zero API) */

const CACHE_NAME = 'mygym-diary-standalone-v2-2';

const APP_SHELL_RELATIVE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './css/tokens.css',
  './css/app.css',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/categories.svg',
  './js/constants.js',
  './js/utils.js',
  './js/local-engine.js',
  './js/notifications.js',
  './js/charts.js',
  './js/map.js',
  './js/views/home.js',
  './js/views/calendar.js',
  './js/views/planner.js',
  './js/views/stats.js',
  './js/app.js',
];

function resolveShellUrls() {
  const scope = self.registration ? self.registration.scope : self.location.href;
  return APP_SHELL_RELATIVE.map((rel) => new URL(rel, scope).href);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(resolveShellUrls()))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  const scope = self.registration ? self.registration.scope : self.location.href;
  const indexUrl = new URL('./index.html', scope).href;

  // Navigation requests: cache-first with background refresh, falling back to cached index.html
  // Ensures instant launch on iPhone Home Screen even in Airplane Mode or weak gym Wi-Fi.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(indexUrl).then((cached) => {
          const networkFetch = fetch(request)
            .then((response) => {
              if (response && response.ok) {
                cache.put(indexUrl, response.clone());
              }
              return response;
            })
            .catch(() => cached);

          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // Static app shell assets: cache-first with stale-while-revalidate
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    )
  );
});
