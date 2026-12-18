DROP VIEW application_roles;
CREATE VIEW application_roles AS
 SELECT user_id,role FROM assigned_application_roles
 UNION ALL
 SELECT a.user_id,m.value AS role
 FROM accounts a
 CROSS JOIN json_each('["events_manager","announcements_manager","media_manager","community_manager","reading_manager","resources_manager","finance_manager","shop_manager"]') m
 WHERE EXISTS (SELECT 1 FROM account_roles s WHERE s.user_id=a.user_id
   AND (s.role='staff_coach' OR (s.role='staff' AND m.value NOT IN ('finance_manager','shop_manager'))))
 AND NOT EXISTS (SELECT 1 FROM account_roles r WHERE r.user_id=a.user_id AND r.role=m.value);
