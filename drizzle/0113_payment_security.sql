CREATE TABLE payment_step_up (
 token_hash TEXT PRIMARY KEY REFERENCES account_sessions(token_hash) ON DELETE CASCADE,
 user_id TEXT NOT NULL,
 expires INTEGER NOT NULL
);
CREATE INDEX payment_step_up_user ON payment_step_up(user_id);
CREATE TABLE payment_security_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 actor_id TEXT NOT NULL,
 action TEXT NOT NULL,
 target TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('authorized','verified','failed','locked'))
);
CREATE INDEX payment_security_audit_date ON payment_security_audit(created_at DESC,id DESC);
-- Role changes and password changes revoke existing payment unlocks.
CREATE TRIGGER payment_lock_role_grant AFTER INSERT ON account_roles
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
CREATE TRIGGER payment_lock_role_revoke AFTER DELETE ON account_roles
BEGIN DELETE FROM payment_step_up WHERE user_id=OLD.user_id; END;
CREATE TRIGGER payment_lock_admin_grant AFTER INSERT ON media_admins
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
CREATE TRIGGER payment_lock_admin_revoke AFTER DELETE ON media_admins
BEGIN DELETE FROM payment_step_up WHERE user_id=OLD.user_id; END;
CREATE TRIGGER payment_lock_password AFTER UPDATE OF password_hash,salt ON accounts
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
