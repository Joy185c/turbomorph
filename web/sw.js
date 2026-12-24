const CACHE_NAME = "turbo-ar-v12";
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=12",
  "./app.js?v=12",
  "./world_system.js",
  "./world_props.js",
  "./vehicles.js",
  "./manifest.json",
  "./icon.svg",
  "./assets/monster_truck.glb",
  "./assets/body_paint.png",
  "./assets/body_paint_yellow.png",
];

// Code files ALWAYS use Network-First so deploys never mix stale HTML with new JS!
const NETWORK_FIRST_EXT = /\.(?:html|js|css|json)$/i;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  const isCode = url.pathname.endsWith("/") || NETWORK_FIRST_EXT.test(url.pathname);
  if (isCode) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return resp;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Heavy binary assets (.glb, .png, .svg) stay Cache-First for instant loads
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return resp;
      });
    })
  );
});
