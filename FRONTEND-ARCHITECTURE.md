# Frontend architecture (3.0 RC31)

The app uses native browser ES modules, with no runtime framework or new dependencies. The stationary header, existing hash routes, API contracts, and database migrations are unchanged. The service worker caches the static frontend dependency graph, and `npm run release:check` verifies each module is included and served by the compiled worker.

## Entry point and boundaries

- `public/app.js`: initializes account-scoped preferences, player, catalog and navigation; manages hash routing, retained panels, scroll position, and refresh coordination. It does not own page markup.
- `features/routes.js`: routes a page and its explicit view/context to the appropriate renderer. The route dispatcher is independent of the entry point's mutable globals.
- `features/navigation.js`: page metadata and navigation selection.
- `features/catalog.js`: recording catalog, Glimmers, viewed state, and request coalescing. Exposes stable array references so the player and search continue to see refreshed data. The status getter reflects request errors and recovery; a UI callback updates the logo ring.
- `features/components.js`: shared markup helpers (stacks, sections, collection cards).
- `features/updates.js`: version checks and service worker registration.

## Page features

| Module | Responsibility |
| --- | --- |
| `features/home.js`, `dashboard.js` | Home, Together, Scripture and events summary |
| `features/media.js` | Media library, collections, history, continuation, playback detail and transcript rendering |
| `features/glimmers.js` | Glimmers viewer, archive and reports |
| `reels.js`, `story-playback.js` | Composer, sharing, comments/reactions and playback gestures |
| `features/profile.js`, `account.js`, `theme.js` | Profile, account controls, sync settings and appearance |
| `features/bible.js`, `verse-tools.js` | Scripture reading and personal verse tools |
| `features/songs.js`, `transpose.js`, `song-lyrics.js` | Song catalog, chords and lyrics |
| `groups.js`, `features/fellowship.js` | Group directory, creation, joining, prayer requests, and polls |
| `features/messages.js` | Chat, replies, pins, pagination |
| `features/notifications.js`, `announcements.js` | Inbox, quiet hours, push preferences and announcements |
| `features/events.js` | Events, RSVP and calendar exports |
| `admin.js` | Administrative content management |
| `features/search.js` | Global search |

Shared services: `api.js` (network requests); `ui.js` (account-scoped storage and common UI); `preference-sync.js` (personal settings sync); `player.js` (playback); `offline-media.js` (downloads); `features/forms.js` and `community-common.js` (form/request helpers).

## Maintenance rules

- Keep page-specific DOM rendering in the feature module. Pass view elements, state, and callbacks explicitly rather than importing `app.js`.
- Keep API paths and hash routes compatible with existing links. Legacy `reels` identifiers are deliberately retained internally.
- Use the common API and UI helpers. Keep public shell modules in the flat root or `features/` directory to match the existing service worker's fetch policy; add each new module to `SHELL` in `public/sw.js`.
- Run `npm run release:check` before packaging. Use `tools/browser-smoke.py` for actual browser navigation/layout testing and the production checklist for deployment acceptance. The new module tests exercise catalog refresh/coalescing, Glimmer selection and badge state, media rendering, and import/dispatch of the route graph using simulated controls.
- Preserve `.preview/` and `.env` separately on upgrade. Never distribute private data or generated `dist/` files in the source ZIP.

The primary frontend modularization milestone is complete. Feature modules can be split further if their responsibilities grow; there is no reason to add a framework merely to reorganize files. This refactoring is not a measured runtime performance improvement and does not replace browser/device testing or a security audit.
