// Service worker: lets phones install Collection Monitoring and open it quickly.
// It only stores the app's own files (page, scripts, styles, icons). API answers, which hold member
// and payment data, are never stored on the phone: they always come straight from the server.
const CACHE = "cm-app-v1";
const SCOPE = self.registration.scope; // "https://host/" or "https://host/<base path>/"
const APP_PAGE = SCOPE;
const MAX_ENTRIES = 80;

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll([APP_PAGE, `${SCOPE}manifest.webmanifest`, `${SCOPE}icon-192.png`]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

/** Keeps the cache small: built files have new names on every release, so old ones pile up. */
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) {
    if (key.url !== APP_PAGE) await cache.delete(key);
  }
}

async function store(request, response) {
  if (!response.ok || response.type !== "basic") return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
  await trim(cache);
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !request.url.startsWith(SCOPE)) return;
  if (/(^|\/)api\//.test(url.pathname)) return; // never touch API calls

  // Pages: always try the server first so a new release shows at once; offline, open the saved app.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          const contentType = response.headers.get("content-type") || "";
          if (contentType.includes("text/html")) event.waitUntil(store(APP_PAGE, response.clone()));
          return response;
        })
        .catch(() => caches.match(APP_PAGE).then(saved => saved || Response.error()))
    );
    return;
  }

  // Built files carry a content hash in their name, so a saved copy is always the right one.
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      caches.match(request).then(saved => saved || fetch(request).then(response => {
        event.waitUntil(store(request, response.clone()));
        return response;
      }))
    );
    return;
  }

  // Icons and other public files: the server's copy, or the saved one when offline.
  event.respondWith(
    fetch(request)
      .then(response => {
        event.waitUntil(store(request, response.clone()));
        return response;
      })
      .catch(() => caches.match(request).then(saved => saved || Response.error()))
  );
});
