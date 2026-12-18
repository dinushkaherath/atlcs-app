# EVC → atlcs one-time exporter + importer

Scope v1 (runtime-selectable): **Georgia only** (campus slug `atl`),
**Bible reading data** (schedules/plans, portions, enrollments, reading
logs → progress), **usernames & passwords** (email, username, profile
basics, bcrypt hash for verify-then-rehash). Avatars import only if the
bundle carries `photo_base64`+`mime`. Groups/messages/leaderboard/raffle
can be exported for archive; the importer reports them **NOT IMPORTED**
(no atlcs home in v1) — never silently dropped.

Scripts live in `scripts/evc-migration/`; background and decisions in [PLAN.md](PLAN.md).

## Files

| File | What |
|---|---|
| `export_evc.rb` | Rails-runner exporter (read-only SQL, column allowlists) |
| `import_atlcs.mjs` | Node importer: dry-run default, generates idempotent D1 SQL |
| `lib/bundle.mjs` | Bundle format, canonical-JSON checksums, validation |
| `lib/books.mjs` | Reading-label parser compatible with atlcs semantics |
| `lib/bcrypt.mjs` | Pure-JS bcrypt verify (Workers has no bcrypt) |
| `legacy-login-hook.js` | Verify-then-rehash snippet for atlcs `worker/accounts.js` |
| `atlcs-legacy-credentials.sql` | `legacy_id_map` + `legacy_credentials` migration |
| `tests/run_tests.mjs` | Synthetic-fixture tests (`node tests/run_tests.mjs`) |

## How passwords work

Rails bcrypt hashes cannot convert to atlcs PBKDF2. Imported new accounts
get a placeholder password plus a `legacy_credentials` row (username +
bcrypt hash). With the login hook integrated, first sign-in with the old
EVC password verifies against bcrypt, rehashes to PBKDF2, and deletes the
legacy row. Accounts whose email already exists in atlcs **merge**: atlcs
password/profile win, no legacy hash stored, progress unions. Sessions
never migrate. Username login does not exist in atlcs (email only);
username is preserved in `legacy_credentials` and the profile name.

**Without the hook integrated, imported users cannot sign in** (except via
email-code reset). Integrate + test the hook on staging before prod import,
or announce forced reset instead.

## Runbook

### 0. Decisions / pre-flight

- Confirm Georgia scope (`atl` slug) and parts.
- Who holds Rails prod + Cloudflare D1 access; staging D1 available?
- Back up atlcs D1 first (atlcs backup scripts) and verify the backup.
- Check final table shapes on staging: `PRAGMA table_info(accounts);`
  `profiles`, `account_content`, `reading_plans`, `community_memberships`.
- Verify frontend preset-plan handling matches `preset:evc-<id>` selection
  values with `reading_plans.id = evc-<id>` (assumption from
  `worker/account-content.js` planPattern + `worker/reading-schedule.js`).

### 1. Export (Rails prod server)

```bash
# copy export_evc.rb to the server, then:
export EVC_EXPORT_PASSPHRASE='...'   # from a password manager, not chat
bin/rails runner /path/to/export_evc.rb -- \
  --campus georgia --only users,plans,progress \
  --out /secure/evc-export.json \
  --encrypt-passphrase-env EVC_EXPORT_PASSPHRASE
# writes /secure/evc-export.json.enc, mode 0600, prints counts only
```

Options: `--campus atl|georgia|all`, `--only users,plans,progress,avatars,groups,messages,leaderboard,raffle`
(or `all`), `--include-no-campus-users`, `--force`.
Without `--encrypt-passphrase-env` the bundle is plaintext JSON (still
0600) — encrypt with `age`/`gpg` before it leaves the server in that case.
Transfer over SSH/TLS only. The bundle contains password hashes + PII:
never commit it, never paste it into chat/tickets.

### 2. Dry-run import (any machine with Node 22+)

```bash
cd scripts/evc-migration
node tests/run_tests.mjs   # sanity
EVC_EXPORT_PASSPHRASE='...' node import_atlcs.mjs \
  --bundle evc-export.json.enc --decrypt-passphrase-env EVC_EXPORT_PASSPHRASE \
  --only users,plans,progress --campus georgia
# writes import.sql (0600, contains hashes) + import-report.json
```

Review `import-report.json`: user counts, duplicate emails, unparseable
portion titles (fix in EVC and re-export, or `--drop-unparseable-entries`;
completed logs for them import as `previous` breadcrumbs, not completion),
admin legacy IDs (roles are NOT granted — promote manually), NOT IMPORTED
parts. Optional `--existing snapshot.json`
(`{accounts:[{user_id,email}], legacy_id_map:[...]}` exported from D1)
estimates merges in dry-run; SQL merges correctly without it.
`--community-approve` auto-approves migrated users into the community
(off by default — explicit decision; grants groups/DMs).

### 3. Rehearse on staging / local sqlite

```bash
node import_atlcs.mjs --bundle evc-export.json.enc \
  --decrypt-passphrase-env EVC_EXPORT_PASSPHRASE \
  --apply --wrangler-db <STAGING_DB> --local   # or --remote for staging D1
# or against a local sqlite file with atlcs schema:
node import_atlcs.mjs --bundle ... --apply-sqlite rehearsal.db
```

Integrate the legacy-login hook on staging (see file header), then test:
sample EVC-only user signs in with old password; merged user signs in with
atlcs password; wrong password rejected; MFA accounts still challenged;
progress dates/streaks match EVC for sample users; today's reading matches.

### 4. Apply to production D1

```bash
node import_atlcs.mjs --bundle evc-export.json.enc \
  --decrypt-passphrase-env EVC_EXPORT_PASSPHRASE \
  --only users,plans,progress --campus georgia \
  --apply --wrangler-db <PROD_DB> --remote
```

Re-running the same bundle is a no-op (legacy_id_map + conflict rules).
Freeze EVC writes during final export→import, or accept delta loss and
re-run a fresh export (idempotent) to catch up.

### 5. Validation queries (D1)

```sql
SELECT entity, COUNT(*) FROM legacy_id_map GROUP BY entity;
SELECT COUNT(*) FROM legacy_credentials;              -- awaiting first login
SELECT COUNT(*) FROM accounts WHERE password_hash='evc-legacy-pending';
SELECT kind, COUNT(*) FROM account_content
  WHERE user_id IN (SELECT new_id FROM legacy_id_map WHERE entity='user')
  GROUP BY kind;
-- orphan check (expect 0):
SELECT COUNT(*) FROM account_content c LEFT JOIN accounts a ON a.user_id=c.user_id
  WHERE a.user_id IS NULL;
SELECT id, name, json_array_length(entries) FROM reading_plans WHERE id LIKE 'evc-%';
```

Reconcile against `import-report.json` + bundle manifest counts
(deltas: merged accounts, duplicate/invalid emails skipped,
incomplete logs, unparseable titles).

### 6. Rollback

Surgical (preferred, leaves native atlcs data alone), children first:

```sql
DELETE FROM legacy_credentials WHERE user_id IN
  (SELECT new_id FROM legacy_id_map WHERE entity='user');
DELETE FROM account_content WHERE user_id IN
  (SELECT new_id FROM legacy_id_map WHERE entity='user')
  AND kind IN ('reading-progress','reading-selection');
-- Only accounts the importer created (placeholder password still set):
DELETE FROM profiles WHERE user_id IN
  (SELECT user_id FROM accounts WHERE password_hash='evc-legacy-pending');
DELETE FROM accounts WHERE password_hash='evc-legacy-pending';
DELETE FROM reading_plans WHERE id LIKE 'evc-%';
DELETE FROM legacy_id_map;
```

Caveat: merged accounts' unioned progress marks cannot be un-unioned
surgically — restore the pre-import D1 backup for a full rollback.
Users who already signed in (rehash done) keep their atlcs password
either way; communicate before rolling back after cutover.

### 7. Cleanup / sunset

- Delete bundle, `import.sql`, and passphrase copies after validation +
  agreed retention window; keep one encrypted archive if required.
- After the migration window: drop `legacy_credentials`, remove the
  bcrypt verifier + hook from atlcs; remaining placeholder accounts use
  email-code reset. Keep `legacy_id_map` for audit/rollback.
- Decommission EVC only after a full reading cycle on atlcs.

## Known limits

- Portion titles must be chapter labels (`John 3`, `John 4-5`, `Gen 1; John 3`).
  Verse-level/free-text titles are reported, not guessed.
- Only each user's active/personal plan becomes their selection; other
  enrollments stay in the bundle as history.
- Avatar files don't move yet (metadata export; import needs resized
  `photo_base64` ≤512 KB jpeg/png/webp added to the bundle).
- Exporter untested against live Rails (no Ruby/prod access here);
  first run it against staging/a restored dump and compare counts.
