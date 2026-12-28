// BUMPED TO v21 ON 2026-12-15 TO EVICT A SERVICE WORKER THAT WAS SERVING AN
// OLD BUILD. Reported as "/soon shows half the homepage", and it survived both
// a site-data clear and a `?x=1` cache-buster -- which is the signature of the
// SERVICE WORKER rather than of any cache: it intercepts the request before
// either is consulted, so a query string cannot get past it. The stored build
// predated the /soon route, so the router fell through to the home page.
//
// Changing this string is what repairs an affected device by itself: the
// browser revalidates /sw.js on navigation (it is max-age=0, must-revalidate
// in vercel.json), a new CACHE name makes this a different worker, `activate`
// deletes every cache that is not this one, and skipWaiting + clients.claim
// put it in charge at once. index.html then reloads on `controllerchange`.
//
// So BUMP THIS whenever a release must reach devices that are holding an old
// one. It costs one extra download per visitor and nothing else.
const CACHE = 'bu-v21';
// NOTE: do NOT precache '/', it 302-redirects to /10years.html (see vercel.json)
// and caching a redirected response under '/' poisons the fallback. Cache the
// real app document instead.
const PRECACHE = ['/index.html'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ));
  self.clients.claim();
});

// Network-first everywhere, so deploys show up on next load instead of being
// masked by a stale cached copy. Cache is only a fallback for offline use.
//
// API routes are skipped entirely: their data (playlist, streams, leaderboard)
// changes throughout the day, so falling back to a cached response on a
// flaky/cold-start network would silently show stale data instead of just
// failing — e.g. a cached Day 23 playlist reappearing on app relaunch even
// after Day 24 has gone live, until the next manual reload catches up.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Only cache same-origin requests; skip external APIs (Last.fm, ListenBrainz, etc.)
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) {
        const clone = res.clone(); // clone synchronously before returning res
        caches.open(CACHE).then(c => c.put(e.request, clone));
      }
      return res;
    }).catch(() => caches.match(e.request))
  );
});
