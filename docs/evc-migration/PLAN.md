# EVC → atlcs data migration plan (summary)

One-time port of Every Verse Counts (Rails 8 API + Postgres) data into
atlcs-app (Cloudflare Worker + D1 + R2). Runbook: [README.md](README.md).
Scripts: `scripts/evc-migration/`.

## Scope v1

Runtime-selectable parts; default **Georgia only** (campus slug `atl`),
**Bible reading data** (schedules/plans, portions, enrollments, reading
logs → progress), **usernames & passwords**. Groups, messages,
leaderboard, and raffle can be exported for archive; the importer
reports them NOT IMPORTED (no atlcs home in v1) rather than dropping
them silently.

## Mapping

| Rails (EVC) | atlcs-app home |
|---|---|
| users | `accounts` + `profiles` (+ avatars, community memberships) |
| schedules + portions | `reading_plans` (`id = evc-<id>`, entries JSON date→passage) |
| enrollments / selection | `account_content` reading-selection (`preset:evc-<id>`) |
| reading_logs | `account_content` reading-progress chapter marks (union on merge) |
| groups / messages | exist in atlcs; deferred past v1 |
| leaderboard, raffle, enjoyments channel, invite codes, campuses | no home yet — archive / upstream decision |

IDs remap through a `legacy_id_map` table (idempotency + rollback key);
re-running the same bundle is a no-op. Merge rule: if the email already
exists in atlcs, the atlcs account/password/profile win and progress
marks union; no legacy hash is stored for merged accounts. Admin roles
are never granted by the importer.

## Passwords

Rails bcrypt cannot convert to atlcs PBKDF2 (Workers has no bcrypt).
Imported new accounts get a placeholder password plus a
`legacy_credentials` row (username + bcrypt hash). A temporary pure-JS
bcrypt verifier in the login hook (`legacy-login-hook.js`) verifies the
old password on first sign-in, rehashes to PBKDF2, and deletes the
legacy row — zero resets. Fallback: forced reset via the existing
8-digit email code. Sessions never migrate; username login does not
exist in atlcs (email only), username is preserved in
`legacy_credentials` and the profile name. Sunset: drop
`legacy_credentials` and the verifier after the migration window.

## Security

Exporter is read-only SQL with column allowlists (tokens/IPs never
exported), prints counts only, bundle mode 0600, optional passphrase
encryption. The bundle contains password hashes + PII: transfer over
SSH/TLS only, never commit it. Importer is dry-run by default and
re-filters campus/parts as defense-in-depth.

## Open decisions

- Campus scope beyond Georgia (UTK stays on EVC, own instance, or
  campus support upstream).
- Password path: verify-then-rehash hook (implemented) vs forced reset.
- Community auto-approve for migrated users (off by default).
- Who becomes atlcs administrator vs reading manager (manual promotion).
- Leaderboard / raffle / enjoyments fate; avatar file transfer.
- Verify final D1 table shapes + frontend preset handling on staging;
  exporter first run against staging/a restored dump.
