> **Public source copy.** This is a cleaned snapshot of the ACS Student App source.
> Copyrighted Bible translations (ESV, NIV, NASB, NKJV, NLT, CSB and the Recovery Version text)
> are not included, so the Read tab and tests that need them will not work without your own licensed copies.
> KJV, ASV and YLT are included. Internal runbooks referenced below (production checklist, release notes)
> are kept private.

# ACS

Mobile-first, installable web app for Atlanta Christian Students. The app plays videos and audio added through the Admin Panel, displays Songbase lyrics and chords in the app, and uses D1 for accounts, media, small groups, messaging, and Web Push subscriptions. R2 stores photos and videos shared in Glimmers.

## Local development

Run `npm run preview` using Node 22.16+ (Node 24 LTS recommended) and open `http://127.0.0.1:4178`. Preview data persists in `.preview/` by default. Stop the server before copying that private directory to a replacement project. Preserve private `.env` settings and any custom `ATLCS_PREVIEW_DB` file and its associated upload directory. Use the loopback URL for local tests, or Tailscale Serve HTTPS for testing on devices in your tailnet. Playback history is stored in account-scoped browser storage. Run `npm run release:check` for the local release gate. See `PRODUCTION-CHECKLIST.md` for the remaining manual checks.

## Cloudflare Worker deployment

Follow [the production checklist](PRODUCTION-CHECKLIST.md) for the existing ACS deployment. For a new standalone environment, create a D1 database and R2 bucket and put their identifiers in that environment’s Wrangler configuration. Configure the bootstrap key before onboarding accounts. Email is optional for community access. Initialize the session and Web Push secrets for a new environment with `node scripts/push-keys.mjs | npx wrangler secret bulk`. Preserve the existing session and VAPID keys on upgrades to keep sessions and subscriptions working.

Sign in and get community approval to use Small Groups, Messages, and Glimmers. Approved members with an invite-only link can request a seat. Small group leaders can edit the group, manage leadership among existing members, and request deletion. A separate current member approves deletion when the group has multiple members. Push is opt-in on each device in Notifications. On iOS, enable it from the installed Home Screen app.

## Profile feedback and optional email

Profile feedback is always saved to D1 (apply migration `0023_feedback` before deployment). Administrators can read it in Admin Panel → Feedback inbox, without any email configuration. No sender identity is stored. Email is optional: if all three settings are present, a notification is sent to `feedback@example.org` through Cloudflare Email Sending. [Onboard a sender domain](https://developers.cloudflare.com/email-service/get-started/send-emails/) and [verify the destination address](https://developers.cloudflare.com/email-service/configuration/destination-addresses/). Set `ACS_FEEDBACK_FROM` to a sender address on that domain and `ACS_FEEDBACK_EMAIL_ACCOUNT_ID` to its Cloudflare account ID. Create an account-scoped **Email Sending Write** API token and set it as `ACS_FEEDBACK_EMAIL_TOKEN`. Use `npx wrangler secret put` for the token on the Worker deployment. For the Node preview, set the same variables in a private `.env` file.

## Community membership and direct messages

After signing in, use **Profile → Community access → Request community access**. An ACS administrator confirms the person’s identity and can approve the request from **Admin Panel → Members → Pending requests**. Accounts without approval can still sign in and use public sections. Administrators receive community access automatically. Email and phone verification are unnecessary for registration or community approval.

Use **Messages** to find an approved member with their email address or phone number, or with the native contact picker where supported. Direct conversations show profile pictures, previews, timestamps, and unread counts. They support replies, reactions, editing and deleting your own messages, and photo, video and voice attachments. Blocking stops new messaging in both directions and preserves the conversation history. With mail configured, ACS attempts to send a generic alert at most once per recipient every five minutes. Users can disable these alerts under **Notifications**. Deleting either account removes the direct conversation and its messages.

- `ACS_FEEDBACK_EMAIL_ACCOUNT_ID` is the Cloudflare account with Email Sending enabled.
- `ACS_FEEDBACK_FROM` is an address on its onboarded sending domain.
- `ACS_FEEDBACK_EMAIL_TOKEN` is an account-scoped **Email Sending Write** API token. Set it with `npx wrangler secret put ACS_FEEDBACK_EMAIL_TOKEN`. The account ID and sender can also be supplied as Worker secrets.

Use a Workers Paid plan for arbitrary account email addresses. With Workers Free, add and verify your test destinations first. For local preview, set the same three values in private `.env` and use the loopback URL or the existing HTTPS preview. [Cloudflare Email Sending setup](https://developers.cloudflare.com/email-service/get-started/send-emails/)

The Node preview applies migrations on startup. To use a local Wrangler database, run `npx wrangler@4.170.0 d1 migrations apply atlcs --local`. Account export includes community records after membership approval.

Email configuration is optional for community access and signup; it is used for feedback notifications, direct message alerts, and password recovery.

## Password reset email

On the Profile page, open **Forgot password?** and enter your account email. Enter the eight-digit code from the email and choose a new password. The code expires after 30 minutes. Setting a new password signs out all devices.

Production sends password resets from `noreply@atlcs.app` through the Worker’s `RESET_EMAIL` binding. Environments without that binding use the Cloudflare Email Sending credentials above. No prior email verification is needed; a valid emailed reset code is still required. Use a Workers Paid plan to send codes to arbitrary account addresses. The Free plan can send to verified destination addresses. [Cloudflare recipient restrictions](https://developers.cloudflare.com/email-service/reference/troubleshooting/#recipient-is-not-a-verified-destination-address)

The reset flow uses migration `0020_password_resets.sql`. The Node preview applies the migration automatically.

## Set up Admin Panel

1. Create your app account under Profile.
2. For a standalone Cloudflare deployment, generate a random setup key of at least 24 characters and set it with `npx wrangler secret put ACS_ADMIN_BOOTSTRAP_TOKEN`.
3. Sign in to the app and open **Profile → Set up admin access**. Use the setup key to assign the first administrator. The bootstrap secret is required for the first administrator, including preview.
4. Open **Profile → Admin Panel**. Under **Manage account roles**, enter an existing account’s email to grant or revoke Administrator, Events Manager, Announcements Manager, Media Manager, or Regular User. Management roles are scoped to their content area. Administrators can manage roles, feedback, and community approvals. Approve your own membership under **Community membership** to access community features such as Glimmer moderation.
5. Add recordings by uploading MP4, M4V, MOV, or WebM video, or MP3, M4A, AAC, WAV, FLAC, Ogg, Opus, or WebM audio. You can also enter direct HTTPS video or audio URLs. The optional recording date appears in the library and player. Set a release date and time on a recording or announcement to publish it later. Admins can edit or cancel upcoming releases in the Admin Panel. Use **Publish an announcement** to add a notice to the app and notify subscribers who opted in. Mark a video as a glimmer to include it in the Glimmers feed. To test locally, pass the key as `ATLCS_PREVIEW_ADMIN_KEY` when starting the preview.

The Bible reader uses the supplied Recovery Version file. Run `node scripts/import-bible.mjs /path/to/RcV.txt` to regenerate the reader’s per-book data. The small-group flow draws on [Dazi](https://zion4life.faith/en/dazi/).

## Songbase

The Songbase tab uses the bundled title index to browse and search. It defaults to English and remembers an explicit language choice in account-scoped browser storage. The same title index also powers the shared song-list picker.

Lyrics and chords normally come from the downloaded catalog described below. For missing local songs, the same-origin ACS song route reads the embedded detail data served by [Songbase’s public song pages](https://songbase.life/303). The fallback requests one song at a time. Availability and the detail format are controlled by Songbase. Recheck usage permissions with Songbase and the applicable content licenses before publishing. ACS preserves copyright notices included in the lyrics.

Successful details are fresh for 15 minutes. ACS can serve a previously fetched copy for up to one hour total during a timeout, service outage, or rate limit. The cache is local to each [Cloudflare data center](https://developers.cloudflare.com/workers/runtime-apis/cache/) or to the running Node preview process. Each upstream attempt has a four-second timeout. ACS makes at most one automatic retry and skips it when Songbase rate-limits the request or supplies `Retry-After`. If recovery fails, the detail view offers an in-app retry.

## Historical release notes (superseded by later release candidates)

The following sections describe earlier versions at the time of their release; see `RELEASE-3.0.md` for subsequent changes.

### Glimmers interface update

Glimmers use a full-screen story viewer and native photo/video file picker. Community glimmers support shared emoji reactions and comments. Apply migration `0005_reel_social.sql` before deploying the updated Worker (`npx wrangler d1 migrations apply atlcs --remote`). Existing reels retain their original persistence and 25 MB upload limit; the design does not introduce 24-hour expiration or a 30-second video restriction. Native picker options depend on the device/browser.

## ACS 2.0 (initial integrated release)

Start with Node 22.13+ (Node 24 LTS recommended) and `npm run preview`. The preview now saves its SQLite database, upload files, session secret, and push keys in `.preview/`. Keep this folder private, and copy it to your replacement project if you want to preserve local preview data. Stop the preview before copying it. The existing `ATLCS_PREVIEW_DB` override still works. For Tailscale, use the existing Serve URL, or set `ATLCS_TAILSCALE_HOST` to your own hostname. Never commit `.preview/` or publish its keys.

Production: back up the database and media, apply migrations `0007_events.sql` and `0008_group_tools.sql` (and any earlier unapplied migrations), then deploy. Use the existing admin setup to publish events. RSVP and ride requests are saved per identity; a ride request is an RSVP category, not an arranged ride. Admins see counts, not a ride dispatch roster. Prayer requests and polls are member-only. Bible notes, highlights, reading progress, media favorites/bookmarks and song favorites are browser-local, not account-synced. Offline cache stores only public static resources; open the app online first and use Save Bible offline. Media Session support is browser-dependent.

Not yet implemented: recurring events, automated event reminders, campus filters, full notification inbox/quiet hours, account recovery/deletion/export, group pins/replies/mutes, shared song lists, media downloads/queue/transcripts, fully automated backup, privacy analytics and complete device/accessibility testing. This release is not a security audit. Do not use private prayer requests for confidential or emergency communications.

## 2.1 stabilization release

Use Node 22.16+ or the current Node LTS with `node:sqlite` support. Run `npm run preview` or `npm run dev`. The default is loopback port 4178. Copy `.env.example` to `.env` to change the port, binding address, or HTTPS hostname. The existing Tailscale hostname remains the default for compatibility; use Tailscale Serve, not a publicly exposed preview listener.

**Preserve your existing `.preview/` directory** when replacing the project. It contains private database, uploads and signing keys. Stop the running preview before copying, backing up or restoring any data. For default storage, run `npm run backup -- ../my-private-backup` and restore into a project without an existing `.preview/` using `npm run restore -- ../my-private-backup`. Both refuse to overwrite an existing destination. Keep backups encrypted/private. Custom database paths require separate backups. The local backup script is not a Cloudflare backup.

Commands: `npm run lint` (syntax checks, not a full lint ruleset), `npm test` (migration/integrity test), `npm run build` (embedded preview assets), `npm run deploy -- --confirm` (emergency only: refuses unless HEAD is a clean `origin/main`; ordinary releases push to main, see AGENTS.md → Verify and release). `dist/` is generated and not included in the release. No third-party npm dependencies are required for preview. No automatic formatter has been introduced.

### Deployment checklist

1. Preserve the existing database and R2 objects with a verified production backup. Set the real D1 ID and R2 bucket configuration in `wrangler.toml` and configure secrets via Wrangler. Never deploy `.env` or `.preview`.
2. Apply migrations, including `0009_stability.sql`, to a staging D1 database first. Test permissions, sign-in, groups, Glimmers, notifications and iPhone PWA offline behavior.
3. Apply the migrations to production after backup, then deploy. Confirm security headers, HTTPS, push subscriptions, and monitoring. The deployment wrapper does not automatically migrate or back up production data.
4. See `CHANGELOG.md` for limitations and unfinished work. This release has not undergone a comprehensive security audit. Photo canvas re-encoding usually removes EXIF when supported; original-file fallback and videos are not guaranteed to be metadata-free. Glimmers remain community-visible, not a private-group media feature.

## 3.0 release candidate

See [RELEASE-3.0.md](RELEASE-3.0.md) for upgrade instructions and remaining production gates.

### Current release and recovery

Use the [production checklist](PRODUCTION-CHECKLIST.md) for the current release gates, exact deployment and rollback commands, backup configuration, retention and isolated recovery. The [release report](RELEASE-CANDIDATE.md) records the migrations, security review, measurements and remaining acceptance work.

### Encrypted database backups (RC11)
See `RELEASE-3.0.md` for passphrase configuration, `backup:encrypt`, `backup:decrypt` and `backup:drill` commands. These tools protect verified SQL exports, not media objects or application secrets. Never upload plaintext exports to public storage. Restore drills are local SQLite tests, not remote D1 restores.

### Media backup (RC13)
See the RC13 section in `RELEASE-3.0.md` for configuration, `npm run media:backup`, `npm run media:verify`, `npm run media:restore`, and recovery limitations. These commands require AWS CLI v2 for remote operations and use a separate empty recovery bucket for restoration.

### Offline Bible and Songbase

The service worker downloads all 66 bundled Bible books and the title index on installation. The production Worker maintains a derived Songbase catalog in a dedicated, private R2 bucket (`atlcs-songbase`, binding `SONGBASE_BUCKET`). Its existing five-minute scheduled maintenance trigger attempts initialization on its next invocation, then checks for upstream updates hourly after a successful synchronization. It applies incremental changes using the Songbase v2 `app_data` endpoint and validates the final song count before publishing. Failed updates retain the last successful catalog and are retried by the scheduled trigger. A catalog revision identifies unchanged content independently of its last synchronization time.

On app opening, reconnect, foreground return or pressing refresh in Songbase, the device requests the server catalog via `/api/songbase-library?backend=1`. It sends its saved revision to avoid downloading unchanged content. When the catalog changes, it downloads the new validated snapshot, including lyrics and chords. Before the first successful backend synchronization, or if R2 is unavailable, the existing upstream API remains a fallback. The device snapshot is stored separately from the app shell and retained if synchronization fails. No D1 migration or new API secret is required.

Before deploying the backend sync, provision the R2 bucket once: `npx wrangler r2 bucket create atlcs-songbase`. For staging use `atlcs-songbase-staging`, not the production bucket. Keep public bucket access disabled. The Worker serves only the public song catalog via its existing API. Verify that `catalog-v1.json` appears in R2 and that the API returns `fullSnapshot: true`, `backendRevision`, `backendSyncedAt` and a positive `songCount`. The manual refresh button retrieves the latest successful backend snapshot; it does not force a separate upstream synchronization. Check scheduled Worker logs if initialization or subsequent synchronization fails. Large catalog parsing may require a Workers Paid CPU budget; verify against the real catalog and your plan. No new Cron Trigger is necessary.

On a fresh device, remain online until Songbase reports the number of songs saved for offline use and the service worker finishes installing. Browser storage may be evicted or unavailable, particularly in private browsing; reopen online to restore the library. Verify redistribution rights for Bible and song content before public release. This supports text and chords, not offline audio recordings. Test the live Songbase bulk endpoint and physical iOS/Android offline launches before releasing.
