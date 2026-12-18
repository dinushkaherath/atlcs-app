CREATE TABLE account_mfa (
 user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
 encrypted_secret TEXT NOT NULL,
 last_counter INTEGER NOT NULL DEFAULT -1,
 enabled_at INTEGER NOT NULL
);
CREATE TABLE account_mfa_enrollment (
 user_id TEXT PRIMARY KEY REFERENCES accounts(user_id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL REFERENCES account_sessions(token_hash) ON DELETE CASCADE,
 encrypted_secret TEXT NOT NULL,
 expires INTEGER NOT NULL
);
CREATE TABLE account_mfa_recovery (
 user_id TEXT NOT NULL REFERENCES account_mfa(user_id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL,
 PRIMARY KEY(user_id,code_hash)
);
CREATE TRIGGER account_mfa_lock_on_enrollment AFTER INSERT ON account_mfa
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
CREATE TRIGGER account_mfa_lock_on_disable AFTER DELETE ON account_mfa
BEGIN DELETE FROM payment_step_up WHERE user_id=OLD.user_id; END;
