# Performance: caching (incremental, rebased onto current main)

This is the earlier `perf-caching-bundling` change reapplied onto current
main. Since that branch was cut, upstream already landed several of the
same wins, so they are deliberately NOT duplicated here:

- Service worker shell-hash reuse (`shell-hashes.json`): unchanged shell
  files carry over between releases instead of re-downloading.
- Staff shell files install on demand for staff accounts only.
- `styles-later.js` defers staff/glimmers CSS; fonts are preloaded.
- Worker API responses get `apiCacheControl` + ETag/`notModified`.
- `api.js` quick-saved race shows the saved copy after 800 ms.

What remains, and what this change adds:

1. **Static cache headers** (`public/_headers`): feature/style/root
   JS+CSS `public, max-age=3600, stale-while-revalidate=86400`, vendor
   1 day + 1 week SWR, `index.html`/`sw.js` `no-cache`, `version.json`
   `no-store`. `/assets/*` is excluded — Bible/song assets there are
   auth-gated and must not be shared-cached.
2. **In-memory API SWR + dedupe** (`public/api.js`): repeat navigations
   within the TTL (60 s public/events, 30 s account data) render from
   memory with zero requests; concurrent calls for the same path share
   one in-flight fetch. Cleared per-account in `clearAccountCache`.
   The quick-saved race and offline snapshot behavior are unchanged.
3. **Unread polling** (`public/app.js`): 10 s → 30 s base interval.
   Push and read events already bypass the interval.

## Risks / review notes
- SWR can show ≤60 s stale public data / ≤30 s account data on repeat
  navigation; writes still go network-first.
- `_headers` `/*.js` / `/*.css` patterns assume Cloudflare splat
  matching; directory rules cover features/styles/vendor regardless.

Tests: `tests/perf-caching.test.mjs` (static assertions).
