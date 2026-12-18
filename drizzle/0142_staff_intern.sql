CREATE TABLE staff_intern_grants (
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 granted_at INTEGER NOT NULL
);
CREATE TRIGGER intern_lock_role_grant AFTER INSERT ON staff_intern_grants
BEGIN DELETE FROM payment_step_up WHERE user_id=NEW.user_id; END;
CREATE TRIGGER intern_lock_role_revoke AFTER DELETE ON staff_intern_grants
BEGIN DELETE FROM payment_step_up WHERE user_id=OLD.user_id; END;

DROP VIEW application_roles;
DROP VIEW assigned_application_roles;
CREATE VIEW assigned_application_roles AS
 SELECT user_id,'administrator' AS role FROM media_admins
 UNION ALL SELECT user_id,role FROM account_roles
 UNION ALL SELECT user_id,'intern' FROM staff_intern_grants;

CREATE VIEW application_roles AS
 SELECT user_id,role FROM assigned_application_roles
 UNION ALL SELECT user_id,'staff' FROM staff_intern_grants i
 WHERE NOT EXISTS (SELECT 1 FROM account_roles r WHERE r.user_id=i.user_id AND r.role='staff')
 UNION ALL SELECT a.user_id,m.value FROM accounts a
 CROSS JOIN json_each('["events_manager","announcements_manager","media_manager","community_manager","reading_manager","resources_manager","finance_manager","shop_manager"]') m
 WHERE (EXISTS (SELECT 1 FROM account_roles s WHERE s.user_id=a.user_id AND s.role='staff_coach')
 OR (m.value NOT IN ('finance_manager','shop_manager') AND EXISTS
 (SELECT 1 FROM assigned_application_roles s WHERE s.user_id=a.user_id AND s.role IN ('intern','staff'))))
 AND NOT EXISTS (SELECT 1 FROM account_roles r WHERE r.user_id=a.user_id AND r.role=m.value);
