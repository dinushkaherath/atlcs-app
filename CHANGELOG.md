# Get Rooted Bible reading plan

- Added a top-level reading-plan selector beside Free ebooks.
- Selecting Get Rooted opens the complete reading for the selected day, including every assigned chapter and multiple books in one continuous view.
- Added per-chapter completion, verse selection, saved verses and text-size controls within full daily readings.
- The August 2026–April 2027 weekday schedule and full readings work offline; schedule dates use the device's local calendar.

# 3.0.0-rc.34 — ACS release candidate

- Fixed offline English Hymnal number and lyrics search against the published Songbase mapping.
- Added direct replies, reactions, edit/delete, stable media playback and adaptive unread synchronization.
- Updated Glimmer gestures, author-only activity, expiration and bounded dry-run storage cleanup.
- Added Bible multi-verse actions and offline study navigation, plus collection downloads with safe range resume.
- Added incremental encrypted media backups, backup status, an isolated restore drill and stricter application security headers.
- Apply the migrations listed in the [release report](RELEASE-CANDIDATE.md) after completing the [production gates](PRODUCTION-CHECKLIST.md).

# Media management update

- Edit collection artwork independently of recording artwork using a local JPEG, PNG or WebP image or a direct HTTPS image URL. Uploaded images are resized and compressed before storage; use default picture to restore the automatic cover.
- Filter the media library by collection and bulk-edit selected recordings or every recording in a collection. Only explicitly selected metadata fields are updated; source files, titles, transcripts, and scheduled releases are preserved.
- Apply `0030_media_collection_artwork.sql` (and earlier pending migrations) before deploying. Collection artwork is included in D1 backups. Bulk moves do not transfer collection-specific covers to the destination collection.

# 3.0.0-rc.33 — ACS integrated release

- Unified desktop and mobile tabs. Removed outbound resource and giving links, and updated the Home greeting and date for Eastern Time.
- Added scoped roles for events, announcements, and media. Administrators manage role grants and review feedback. Events managers can save drafts and publish events.
- Added small group co-leadership, group editing, deletion approval, and streamlined group creation. Group leaders are assigned through membership independently of application roles.
- Added email verification, direct messages with blocking and unread counts, and optional generic email alerts. Verification is required for Small Groups, direct messages, community Glimmers, and related account export records.
- Fixed Songbase requests in the Worker, added retry and bounded caching, and defaulted song browsing to English.
- Apply migrations `0024_small_group_leadership_and_deletion.sql`, `0027_acs_email_verification_direct_messages.sql`, and `0028_acs_granular_rbac.sql` plus any earlier pending migrations. Existing accounts retain their sessions and grants and can verify from Profile. See [the production checklist](PRODUCTION-CHECKLIST.md).

# Update: ACS branding and reliable feedback

- Save feedback in D1 regardless of email availability; admin-only feedback inbox.
- Optional email notifications to feedback@example.org.
- Simplify desktop, mobile, and installed app branding to ACS.
- Apply migration 0023_feedback before publishing.

# RC32 — Fixed viewport header

- Replaced sticky positioning with fixed positioning on desktop and mobile.
- Reserved matching header space, including mobile safe-area inset. Full-screen Glimmers has no header spacer.

# 3.0.0-rc.31 — frontend modularization

- Extract all remaining page renderers from the entry point: Home/Together/Resources, profile, media, Glimmers, and route dispatch. Extract catalog state, navigation and version checks; keep stable catalog references and coalesced refreshes.
- Split the former `v2.js` into dashboard, events, theme, verse tools and transposition modules; remove the catch-all file. Separate messaging, notifications, announcements and fellowship from the group directory, and account controls from administration.
- Update the static offline manifest and add three frontend regression tests. Document module boundaries in `FRONTEND-ARCHITECTURE.md`.
- Preserve hash routes, database schema, API compatibility and stationary header. No new dependencies or migrations. Actual browser/device testing remains required.

# 3.0.0-rc.30 — stylesheet organization and accessibility

- Split the original stylesheet into foundation, responsive/feature layout, Glimmers, and theme stylesheets while preserving cascade order. Keep the stationary header in refinements.css.
- Fix dark-mode chat bubbles, selected mobile navigation, weekday selections, feature icons and the skip link using theme-aware colors. Restore browser pinch-zoom outside media-specific gesture areas.
- Provide an explicit pause/resume button for photo Glimmers; start paused when reduced motion is enabled. Improve full-screen keyboard focus and truncate long author names in the header.
- Update document titles during navigation and scroll the skip link target into view.
- Precache all new stylesheets and enforce offline stylesheet inclusion in release checks. Add two simulated photo-playback regression tests.
- No database migrations or runtime dependencies. Browser layout, contrast, pinch-zoom and assistive technology still require real-device acceptance testing.

# 3.0.0-rc.29 — account security

- Guard session issuance against a concurrent password change or recovery with conditional SQL. Guard password changes and recovery code creation against stale credentials and revoked sessions; preserve newly issued sessions when a stale password change is rejected.
- Require HTTPS for requests carrying a recognized account-cookie format outside loopback. Apply security headers to cross-origin write rejections too.
- Require 12 characters at registration, consistent with password reset and change. Existing shorter passwords remain usable for sign-in.
- Add five regression tests for credential rotation, revoked sessions, valid password changes and transport/registration policy. No migrations or runtime dependencies.
- These targeted fixes are not an independent security audit; in-flight requests outside the guarded operations may still complete after session revocation. No live D1 or physical-device verification.

# 3.0.0-rc.28 — upload validation and global search

- Move upload header checks into `worker/upload-validation.js`; check declared format against bounded container headers, reject unknown/duplicate multipart fields, and reject unsafe range integers.
- Charge the existing upload rate allowance before parsing multipart bodies, including failed attempts (8 per identity and 35 per trusted network per ten-minute window).
- Extract global search into `public/features/search.js`; display local results immediately, cancel superseded transcript requests and show partial-results status on network failure. Shared group-directory reads may continue in the background; stale results cannot replace the current query.
- Include the search module in the offline app shell. Add four regression tests covering uploads and search. No new schema migrations or dependencies.
- Header checks do not decode or sanitize complete media files, detect malware, remove all metadata or ensure codec compatibility. Some uncommon valid containers may be rejected. Test actual iPhone/Android media before production rollout.

# 3.0.0-rc.27 — network recovery and derived-data maintenance

- Extract shared JSON request handling into `public/api.js` (15-second reads, 30-second writes, caller cancellation and response-body timeouts).
- Never automatically replay timed-out writes; warn that the server may have saved a change. Retry media catalog loading on reconnect.
- Set a three-minute Glimmer upload timeout; retain the current in-app draft and advise checking whether the upload succeeded.
- Scheduled cleanup deletes at most 500 orphaned Glimmer view rows per run; preserves active, expired, archived and disabled-but-existing media records. No user content or inbox history is automatically deleted.
- Add three regression tests. Release checks: 78 JS files, 30 tests, 18 migrations, 15 frontend modules, 21 offline shell URLs.
- No schema changes or new runtime dependencies. Mobile and live production validation remain open.

# 3.0.0-rc.26 — startup and release assurance

- Defer startup preference uploads until after the initial render; retain conflict-aware snapshot downloads and re-read revisions before writes.
- Apply the synchronized theme before mounting the first view; show a startup status while loading.
- Add `npm run release:check` for syntax, regression tests, build, offline module graph, compiled assets and migration journal checks.
- Correct stale preview and administrator setup instructions; add production checklist.
- No database migration or runtime dependency changes.

# 2.1.0 — stabilization release

- Mobile tabs: Home, Bible, Songs, Media, Together; notification settings accessible from header.
- Together directory and Appearance link in Profile; consistent focus styling, compact mobile header, reduced-motion support.
- Media favorites refresh after loading and when changed; playback speed, bookmarks and sleep timer are exposed in the player.
- Versioned app-shell caching, migration of old offline Bible cache, and retryable Bible fetches.
- Origin checks for API writes, bounded JSON reads, security headers, explicit Glimmer cleanup and active/archived social access, preview SQLite foreign keys, and preview source-IP rate-limit input.
- Database indexes, local backup/restore, environment example, deployment configuration guard, syntax and database checks.

## Not complete
This is a partial implementation of the broader proposed cleanup. The remaining work includes full module refactoring, comprehensive authentication recovery/revocation and account deletion/export, server-side metadata sanitization, production backups and security audit, full CSP, rate limiting across all endpoints, pagination and thumbnails, offline media, synchronized preferences, unified notification inbox/quiet hours, recurring events, shared song lists, group unread state, and real-device/end-to-end testing. Do not represent this build as production-certified.

## 3.0.0-rc.1

Account security, selected-record export, notification inbox and quiet hours, group message pins and unread tracking. See RELEASE-3.0.md for verification and open gates.

## 3.0.0-rc.2
- Added group message replies with server-side same-group target validation.
- Added explicit account-backed save/restore of personal settings, reading progress, Bible notes and favorites. Individual categories must fit the 7 KB JSON request limit; saves may be partial on network failure. Local browser storage remains shared between users of the same browser; automatic merge and per-account local isolation are not implemented.
- Added migration 0011. Local API smoke tests verified authentication, preference isolation, member-only message access, reply creation and invalid reply rejection. Browser and production testing remain pending.

## 3.0.0-rc.3
- Administrators can publish up to 52 weekly event occurrences in one action. Each occurrence has its own RSVP and calendar export.
- Group members can create named, ordered shared song lists using the Songbase title picker. Authors, group owners and admins can remove lists; nonmembers cannot access them.
- Migration 0012 adds event series identifiers and group song lists. Repaired migration journal entry for 0011.
- Added automated worker/SQLite API regression tests for event and song list permissions and independent RSVPs.

## 3.0.0-rc.4
- Password recovery using a high-entropy, hashed, single-use recovery code, generated after password confirmation. Password changes invalidate old codes; recovery revokes sessions.
- Password-confirmed account deletion with explicit DELETE confirmation. Administrators and group owners are blocked pending ownership/role review. Removes account records and authored community contributions; old guest identities are retired. Media removal is queued and retried on administrator requests.
- Export includes submitted Glimmer reports. No email delivery or comprehensive privacy audit is included.
- Migration 0013_account_privacy; automated recovery/deletion API test added.

## 3.0.0-rc.5
- Download public library audio or video to IndexedDB and play or remove it from Media / Downloads. HTTPS direct media hosts must permit CORS and supply audio/video content types. Limits: 100 MiB/file and 300 MiB total. No private Glimmer downloads, background downloads, or offline progress sync.
- Media administrators may publish searchable text transcripts or excerpts up to 5,000 characters, subject to the existing 7,000-byte JSON limit. Search returns excerpts and links to the recordings. Migration 0014.
- Corrected refresh of visible home, history, and media slots after loading the catalog or updating playback.

## 3.0.0-rc.6
- Five-minute scheduled event reminders for signed-in accounts with Going or Need a ride RSVPs, starting one hour before the event. Durable inbox entries prevent duplicate reminders. Optional event push preference respects quiet hours. Push attempts are best-effort and are not retried after the inbox claim.
- Scheduled media deletion retries no longer depend on administrator visits; local preview treats already missing files as successfully deleted.
- Production D1 SQL export command with explicit confirmation, private output directory and partial-file protection. Remote execution and R2 backup are not verified or automated.
- Migration 0015 adds event notification preferences and an RSVP lookup index. New regression test covers event timing, recipients and concurrent reminder deduplication.

## 3.0 RC7
- Add revision-checked preference updates and explicit per-category device/account comparison.
- Add concurrent-write and account-isolation regression tests.
- Require refreshed clients for preference writes after upgrade.

## 3.0 RC8
- Resolve authenticated identity before reading browser preferences; scope local storage by stable account ID.
- Reload after authentication changes and recheck identity on foreground/focus.
- Preserve unscoped legacy study data for explicit, non-overwriting import from Profile.
- Clear scoped device data when deleting the current account.
- Existing manual revision-aware sync remains unchanged. Offline startup without a verified identity uses the guest namespace; account data is not exposed. Local storage is not encryption or a security boundary against someone with developer-tool access. Legacy data remains on disk and may be visible to another person using the browser; use separate browser profiles on shared devices. Account switching in another tab is detected on focus, not continuously.

## 3.0 RC9
- Opt-in, account-scoped automatic preference synchronization. Upload local-only changes after edits; apply uncontested remote changes before startup rendering. Review divergent copies manually in Profile.
- Automatic requests carry an expected account identifier; a stale page cannot upload preferences into a newly signed-in account.
- Added synchronization decision and account-switch regression checks. No database migration.

## 3.0 RC10
- Require secret-based administrator bootstrap, rejecting spoofed identity headers.
- Restrictive permissions for newly created preview files.
- Production database backup SHA-256 manifest and verification command.
- Regression coverage for backup corruption and administrator header spoofing.

## 3.0 RC12
- Added verified encrypted database export and replica workflow with scheduling instructions.

### 3.0.0-rc.13
- Encrypted R2 media backup, offline verification and create-only recovery tooling.
- Simulated object-store restoration and tamper regression test.
- Documented recovery prerequisites and limits; no new database migrations.

## 3.0.0-rc.14
- Unified encrypted D1 and R2 recovery sets with authenticated manifests, verified replicas and local overlap protection.
- Added simulated combined-backup regression coverage for corruption and failed exports.

## 3.0.0-rc.15
- Extract Glimmers playback/gesture lifecycle into `public/story-playback.js`; remove obsolete panel-hide listeners on cleanup.
- Debounce global search by 250 ms and invalidate pending results when search input changes or the dialog closes.
- Register the new versioned service worker URL when an update is detected.
- Respect private/no-store cache directives, avoid caching redirects and partial responses, and keep successful online requests usable when Cache Storage writes fail.
- Add service worker policy regression tests. No database migrations or dependencies added.

## 3.0.0-rc.16
- Keep online requests working even when opening Cache Storage fails.
- Preserve old offline Bible cache on failed migration; allow activation and fall back to old cache for offline readings.
- Add accessible search button name and optional Playwright smoke test for 320/390/768/1440px widths.
- All 17 Node tests, syntax checks and build passed. Actual browser test blocked by managed Chromium navigation policy in the development environment; test script is not yet validated end-to-end.

## 3.0.0-rc.17
- Persist pending Glimmer media deletion in the same database batch as record deletion; retry failed object deletions through existing maintenance.
- Reject viewed records for nonexistent or expired Glimmers; preserve support for catalog video Glimmers.
- Batch group unread counts (up to 80 group IDs per query) rather than querying each joined group separately.
- Regression coverage for deletion retries, authorization, viewed IDs, and group unread isolation.

## 3.0.0-rc.18
- Cursor-based group message history, limited to 80 messages per page, with older/latest controls and membership checks on every page.
- Pause periodic polling while browsing older pages; return to latest after sending. Retry read acknowledgement if it previously failed or the page was hidden.
- Added API regression assertions for 166 messages across three pages, cursor validation, no duplicate IDs and outsider denial.
- All 18 automated tests, 49 syntax checks and build passed locally. Browser controls and production performance remain unverified.

## 3.0.0-rc.19

Added database-backed fixed-window abuse limits for Glimmer comments and reports, group creation and new fellowship content. Limits apply per identity and, when available, trusted connecting IP. Scheduled maintenance prunes old counters. Regression test checks comment threshold and independent member access. No schema changes. Limits are not a comprehensive anti-abuse system; shared networks can hit aggregate limits and window boundaries allow bursts.

## 3.0.0-rc.20
- Push requests time out after eight seconds; non-success provider statuses are reported as failures instead of silently accepted.
- Expired subscription removal matches the original owner, registration timestamp and keys to avoid deleting a newer registration after an in-flight response.
- Scheduled reminders, media cleanup and rate-limit cleanup run independently so one rejected task does not prevent the others from starting.
- Three targeted regression tests cover delivery status, expiry races, timeout and scheduler isolation. No schema changes.

## 3.0.0-rc.21
- Extracted notification delivery, subscription endpoint validation, preferences and event reminders into a dedicated worker module; shared error and encoding helpers moved to common.js.
- Updated embedded preview build to retain module imports and copy dependencies. Existing worker exports and APIs are preserved.
- All 52 syntax checks and 21 regression tests passed; embedded worker import and home response smoke check passed. No migrations or dependencies added.

## 3.0.0-rc.22
- Extracted account/session handling, media/admin routes, Glimmers, HTTP request parsing, identity cryptography, rate limits, and pending media cleanup into dedicated worker modules. API names, database schema, password hashing and stored account data remain compatible.
- Compiled worker build now copies all flat worker modules automatically (except the entrypoint and embedded asset stub).
- JSON parsing now validates the exact media type (case-insensitive, with optional parameters), preserves the 7 KB bound, and reports oversize requests even if stream cancellation fails.
- Scheduled maintenance independently removes expired account sessions. Password-confirmed account actions return 401 if the account record has disappeared.
- Verified 23 automated tests, 60 JavaScript syntax checks, build and compiled worker import/homepage. No new migrations. No live Cloudflare or device tests.

## 3.0.0-rc.23
- Extracted community, events, notification settings, transcripts, and personal preferences routes from the main worker.
- Reject malformed API paths and protect pinned-message reads against cross-group references.
- Added tests for invite visibility, capacity, member and network rate limits, and fellowship permissions. No migration or dependencies added.

## 3.0.0-rc.24
- Pin the shared desktop and mobile header to the top during page scrolling using sticky positioning, without changing document scroll behavior or full-screen Glimmers.
- Set scroll padding for keyboard and anchor navigation, including the mobile safe area.
- Add sticky header and Glimmers header visibility assertions to the optional browser smoke test. No new migrations or dependencies.

## 3.0.0-rc.25
- Extract Bible reader, Songbase, and shared JSON fetching into `public/features/`; include all new modules in the offline shell. Failed song-catalog requests can be retried on revisiting the page.
- Add durable, bounded retries for explicit HTTP 429 and 5xx push provider responses. Retry jobs store no original notification text; recheck current subscription, notification preferences, group membership, event RSVP and quiet hours. Migration `0017_push_retries.sql` required.
- Add `npm run benchmark` for a repeatable, synthetic in-memory SQLite API benchmark. No preview or production data is accessed.
- Preserve RC24 stationary header. No new npm dependencies.
