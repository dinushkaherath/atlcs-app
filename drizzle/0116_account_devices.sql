-- Public device identifiers are unrelated to bearer tokens or their hashes.
CREATE TABLE account_session_details (
 token_hash TEXT PRIMARY KEY REFERENCES account_sessions(token_hash) ON DELETE CASCADE,
 device_id TEXT NOT NULL UNIQUE,
 device_label TEXT NOT NULL,
 created_at INTEGER,
 last_seen INTEGER
);
INSERT INTO account_session_details(token_hash,device_id,device_label)
 SELECT token_hash,lower(hex(randomblob(16))),'Existing session' FROM account_sessions;
CREATE TABLE account_security_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 action TEXT NOT NULL CHECK(action IN ('sign_in','revoke_device')),
 device_label TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX account_security_events_user ON account_security_events(user_id,id DESC);
