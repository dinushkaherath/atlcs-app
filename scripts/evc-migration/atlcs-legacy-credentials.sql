-- atlcs-app migration (next drizzle number, e.g. 0195_legacy_credentials.sql)
-- One-time EVC import support: legacy_id_map is the idempotency/rollback key;
-- legacy_credentials holds Rails bcrypt hashes until first login rehashes
-- them to atlcs PBKDF2 (see legacy-login-hook.js), then rows are deleted.
-- Sunset: after the migration window, drop legacy_credentials and the
-- verifier; remaining users use the existing email-code reset.

CREATE TABLE IF NOT EXISTS legacy_id_map (
  entity TEXT NOT NULL,
  legacy_id TEXT NOT NULL,
  new_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(entity, legacy_id)
);

CREATE TABLE IF NOT EXISTS legacy_credentials (
  user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
  username TEXT,
  bcrypt_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
