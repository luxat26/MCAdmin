// =============================================================================
//  Service Worker for /kiosk (offline card on a personal phone).
//  Network-first for the static shell only: the /kiosk page and its /js, /css
//  files. API calls (`/api/*`, card data, SSE) are never intercepted or cached;
//  the last card lives in localStorage (public/js/kiosk-offline.js).
// =============================================================================

const CACHE_NAME = 'mc-kiosk-shell-v2';
const SHELL_PAGE = '/kiosk';
// Styles and modules loaded by kiosk.html before this worker takes control (checked by test/kiosk-offline.test.js).
const SHELL_ASSETS = [
  '/css/kiosk.css?v=12',
  '/js/client-error-reporter.js?v=1',
  '/js/kiosk-staff.js?v=13',
  '/js/kiosk.js',
  '/js/kiosk-card.js',
  '/js/kiosk-day.js',
  '/js/kiosk-guest.js',
  '/js/kiosk-i18n.js',
  '/js/kiosk-links.js',
  '/js/kiosk-live-mail.js',
  '/js/kiosk-offline.js',
  '/js/kiosk-theme.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled([SHELL_PAGE, ...SHELL_ASSETS].map((url) => cache.add(url))))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('mc-kiosk-shell-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/**
 * Cache key for a shell request, or null when the request is not part of the shell.
 * @param {Request} request
 * @returns {string|Request|null}
 */
function shellCacheKey(request) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return null;
  if (request.mode === 'navigate') return url.pathname === SHELL_PAGE ? SHELL_PAGE : null;
  return /^\/(js|css)\//.test(url.pathname) ? request : null;
}

self.addEventListener('fetch', (event) => {
  const key = shellCacheKey(event.request);
  if (!key) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(key, copy)).catch(() => {});
        }
        // Proxy or restarting server (5xx): the stored copy is better than an error page.
        return response.status >= 500 ? caches.match(key).then((hit) => hit || response) : response;
      })
      .catch(() => caches.match(key).then((hit) => hit || Response.error()))
  );
});
