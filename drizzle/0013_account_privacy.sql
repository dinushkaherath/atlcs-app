CREATE TABLE recovery_codes (user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE, code_hash TEXT NOT NULL);
CREATE TABLE retired_identities (user_id TEXT PRIMARY KEY);
CREATE TABLE pending_media_deletions (id TEXT PRIMARY KEY);
