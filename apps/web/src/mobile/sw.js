/*
 * The phone's service worker. It keeps the shell of the page (its HTML, its bundle and its icons), so the page opens on a broken line.
 * It keeps no answer of the server: only the paths of the shell are answered from its cache, and every other request goes to the network.
 * The build puts a version into the name of the cache, so a new build replaces the old shell.
 */
const CACHE = "phone-shell-__VERSION__";
const SHELL = __SHELL__;

const scope = new URL("./", self.location.href).pathname;
const shellPaths = new Set(SHELL.map((path) => new URL(path, self.location.href).pathname));
// The start of the page is asked from the network first, so a new build is seen; the bundle has hashed names and is kept.
const starts = new Set([scope, `${scope}index.html`]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (!shellPaths.has(url.pathname) && !url.pathname.startsWith(`${scope}assets/`)) return;
  event.respondWith(answer(event.request, url.pathname, starts.has(url.pathname)));
});

/* A file is kept under its path alone, so an address with something behind a `?` keeps no second copy, and finds the first one. */
async function answer(request, path, networkFirst) {
  const cache = await caches.open(CACHE);
  if (networkFirst) {
    try {
      const fresh = await fetch(request);
      if (fresh.ok) await cache.put(path, fresh.clone());
      return fresh;
    } catch (failure) {
      const kept = await cache.match(path);
      if (kept !== undefined) return kept;
      throw failure;
    }
  }
  const kept = await cache.match(path);
  if (kept !== undefined) return kept;
  const fresh = await fetch(request);
  if (fresh.ok) await cache.put(path, fresh.clone());
  return fresh;
}
