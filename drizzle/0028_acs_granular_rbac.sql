-- Existing administrator grants stay in media_admins, including during rollout.
CREATE TABLE account_roles (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('events_manager','announcements_manager','media_manager','regular_user')),
  PRIMARY KEY (user_id, role)
);
--> statement-breakpoint
CREATE VIEW application_roles AS
SELECT user_id, 'administrator' AS role FROM media_admins
UNION ALL
SELECT user_id, role FROM account_roles;
--> statement-breakpoint
CREATE TRIGGER protect_last_administrator
BEFORE DELETE ON media_admins
WHEN NOT EXISTS (SELECT 1 FROM media_admins WHERE user_id <> OLD.user_id)
BEGIN
  SELECT RAISE(ABORT, 'Cannot revoke the last administrator.');
END;
--> statement-breakpoint
CREATE TRIGGER protect_administrator_account
BEFORE DELETE ON accounts
WHEN EXISTS (SELECT 1 FROM media_admins WHERE user_id = OLD.user_id)
BEGIN
  SELECT RAISE(ABORT, 'Administrator accounts must be reviewed and demoted before deletion.');
END;
--> statement-breakpoint
ALTER TABLE hub_events ADD COLUMN published INTEGER NOT NULL DEFAULT 1 CHECK(published IN (0,1));
