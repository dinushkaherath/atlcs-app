# Performance: caching & bundling (incremental, no behavior change)

Diagnosis: `public/` 40.1 MB; SW precached 182 shell files (+67 RcV books)
atomically with `cache:'reload'`, so every release re-downloaded several MB
and one failed file failed install. All 377 KB CSS (incl. staff 123 KB)
loaded for every user. API GETs were network-first `no-store` with no TTL,
so every navigation refetched everything; unread polled q10s, announcement
popups q15s. No `Cache-Control` on static assets.

## Changes
1. **Service worker** (`public/sw.js`): precache only the 33-file core shell
   (HTML, core CSS, app.js + its static import graph, manifest, icon).
   Install/account-fill are per-file `Promise.allSettled`, no `cache:'reload'`,
   no atomic `addAll`. Route/staff/media modules runtime-cache on first use
   with stale-while-revalidate inside the versioned cache (new release =
   fresh cache, modules refetch on demand only, never all at once).
2. **Headers** (`public/_headers`): static JS/CSS/assets
   `public, max-age=3600–86400, stale-while-revalidate=…`; `index.html`/`sw.js`
   `no-cache`, `version.json` `no-store`.
3. **Lazy staff CSS**: `styles/staff.css` (123 KB) removed from index.html,
   loaded once when a staff/admin/finance/appointments route opens.
4. **API client** (`public/api.js`): in-memory SWR + in-flight dedupe for
   cached GETs (public/events 60 s TTL, account data 30 s), cleared on
   account-cache clear/sign-out. Offline snapshot behavior unchanged.
5. **Polling**: unread 10 s → 30 s base, announcement popups 15 s → 60 s
   (focus/visibility/online checks unchanged).
6. **Worker** (`worker/index.js`): public catalog/schedule GETs
   `private, max-age=30, stale-while-revalidate=300` (browser-only, still
   auth-gated, `mine` excluded); everything else `private, no-store` as before.

## Measured (static analysis)
| Metric | Before | After |
|---|---|---|
| Precache files (shell) | 182 (+67 books) | 33 (+ account assets after sign-in) |
| Install atomicity | all-or-nothing, reload bypass | per-file, HTTP-cache friendly |
| Initial CSS | 377 KB | 254 KB (−123 KB staff) |
| Repeat navigation API | refetch every endpoint | 0 requests within TTL; deduped concurrent |
| Polling | unread q10s, popups q15s | q30s / q60s |

## Risks / review notes
- First visit to a route now fetches its module (previously precached);
  offline-first for never-visited routes is reduced. Core reading/home
  shell remains precached; account Bible/song assets still fill after sign-in.
- SWR can show ≤60 s stale public data / ≤30 s account data on repeat
  navigation; writes still go network-first and invalidate via existing flows.
- `/*.js`/`/*.css` `_headers` patterns assume Cloudflare splat matching;
  directory rules cover features/styles/vendor regardless.
- No bundler added: repo has no build deps; code-splitting already exists
  via dynamic route imports — this change stops precache negating it.
  Minification/hashed filenames remain a follow-up if a build step is adopted.

Tests: `tests/perf-caching.test.mjs` (5 static assertions) + syntax checks.
