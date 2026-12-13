// Dawkins Family Hub — travel companion service worker.
// Offline cold start: the app shell is precached on install and served
// cache-first when the network is gone. API requests are NEVER cached and
// NEVER served by this worker — offline data access goes through the local
// store, and the fetch simply fails so the app can show offline status.
//
// Requires a secure context (trusted HTTPS origin, or loopback in
// development) — see docs/travel/pwa-offline-deployment.md.

// Bump when any precached shell asset changes, so activate() retires the old
// cache instead of serving a stale app after an update.
export const SW_VERSION = "dfh-travel-precache-11";

export const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./app.js",
  "./sw.js",
  "./styles.css",
  "./manifest.webmanifest",
  "./icon.svg",
  "./lib/core.js",
  "./lib/store.js",
  "./lib/sync-client.js",
];

function precacheRequests() {
  const base = new URL(self.location.href).href;
  return PRECACHE_URLS.map((url) => new Request(new URL(url, base).href, { cache: "reload" }));
}

export async function onInstall() {
  const cache = await caches.open(SW_VERSION);
  await cache.addAll(precacheRequests());
}

export async function onActivate() {
  const keys = await caches.keys();
  // Only retire this app's own old precaches. A dedicated travel origin is
  // required, but never delete an unrelated cache just because it shares one.
  await Promise.all(
    keys.filter((key) => key.startsWith("dfh-travel-precache-") && key !== SW_VERSION).map((key) => caches.delete(key))
  );
}

function cacheKey(request, { ignoreSearch = false } = {}) {
  const url = new URL(request.url);
  url.hash = "";
  if (ignoreSearch) url.search = "";
  return url.href;
}

export async function onFetch(event) {
  const request = event.request;
  const url = new URL(request.url);

  // Sync API: no service worker involvement. Online it goes to the network;
  // offline the fetch fails and the app reports offline (no stale secrets
  // or data in the Cache API).
  if (url.pathname.startsWith("/api/")) return;
  if (request.method !== "GET" && request.method !== "HEAD") return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(SW_VERSION);
      const cached = await cache.match(cacheKey(request));
      if (cached) return cached;
      try {
        return await fetch(request);
      } catch {
        if (request.mode === "navigate") {
          const shell = await cache.match(cacheKey(new Request(new URL("./index.html", self.location.href))));
          if (shell) return shell;
        }
        return new Response("", { status: 503, statusText: "Offline" });
      }
    })()
  );
}

// In a real service worker `self` exists and the browser drives these
// events. In the Node cold-start harness the exported handlers above are
// invoked directly with the same event shapes.
if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("install", (event) => {
    event.waitUntil(onInstall());
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(onActivate());
  });
  self.addEventListener("fetch", (event) => {
    onFetch(event);
  });
}
