DROP VIEW application_roles;
ALTER TABLE account_roles RENAME TO account_roles_previous;
CREATE TABLE account_roles (
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('events_manager','announcements_manager','media_manager','community_manager','reading_manager','resources_manager')),
  PRIMARY KEY (user_id,role)
);
INSERT INTO account_roles SELECT user_id,role FROM account_roles_previous WHERE role<>'regular_user';
INSERT INTO account_roles SELECT user_id,'reading_manager' FROM account_roles_previous WHERE role='media_manager';
DROP TABLE account_roles_previous;
CREATE VIEW application_roles AS
SELECT user_id,'administrator' AS role FROM media_admins
UNION ALL SELECT user_id,role FROM account_roles;
CREATE TABLE management_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX management_audit_target ON management_audit(target_id,id DESC);
