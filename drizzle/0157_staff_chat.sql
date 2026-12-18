-- The group belongs to the staff roster. No personal account owns or leads it.
INSERT INTO groups(id,title,kind,language,plan,intro,days,start_date,time,zone,minutes,venue,venue_info,visibility,capacity,owner,created)
VALUES ('68c7a63d-91c0-407e-9492-49ad9fcb236a','ACS Staff','','','','Membership follows the ACS staff roster.','[]','','','',0,'','','staff',0,'system:staff',(unixepoch() * 1000));
INSERT INTO group_locks(group_id) VALUES ('68c7a63d-91c0-407e-9492-49ad9fcb236a');

CREATE VIEW staff_chat_users AS
SELECT DISTINCT user_id FROM assigned_application_roles
WHERE role IN ('administrator','staff_coach','staff','intern');

INSERT INTO members(group_id,user_id,joined)
SELECT '68c7a63d-91c0-407e-9492-49ad9fcb236a',user_id,(unixepoch() * 1000) FROM staff_chat_users;

CREATE TRIGGER staff_chat_role_grant AFTER INSERT ON account_roles
WHEN NEW.role IN ('staff','staff_coach')
BEGIN
  INSERT INTO members(group_id,user_id,joined)
  VALUES ('68c7a63d-91c0-407e-9492-49ad9fcb236a',NEW.user_id,(unixepoch() * 1000))
  ON CONFLICT(group_id,user_id) DO NOTHING;
END;

CREATE TRIGGER staff_chat_role_revoke AFTER DELETE ON account_roles
WHEN OLD.role IN ('staff','staff_coach') AND NOT EXISTS (SELECT 1 FROM staff_chat_users WHERE user_id=OLD.user_id)
BEGIN
  DELETE FROM members WHERE group_id='68c7a63d-91c0-407e-9492-49ad9fcb236a' AND user_id=OLD.user_id;
END;

CREATE TRIGGER staff_chat_admin_grant AFTER INSERT ON media_admins
BEGIN
  INSERT INTO members(group_id,user_id,joined)
  VALUES ('68c7a63d-91c0-407e-9492-49ad9fcb236a',NEW.user_id,(unixepoch() * 1000))
  ON CONFLICT(group_id,user_id) DO NOTHING;
END;

CREATE TRIGGER staff_chat_admin_revoke AFTER DELETE ON media_admins
WHEN NOT EXISTS (SELECT 1 FROM staff_chat_users WHERE user_id=OLD.user_id)
BEGIN
  DELETE FROM members WHERE group_id='68c7a63d-91c0-407e-9492-49ad9fcb236a' AND user_id=OLD.user_id;
END;

CREATE TRIGGER staff_chat_intern_grant AFTER INSERT ON staff_intern_grants
BEGIN
  INSERT INTO members(group_id,user_id,joined)
  VALUES ('68c7a63d-91c0-407e-9492-49ad9fcb236a',NEW.user_id,(unixepoch() * 1000))
  ON CONFLICT(group_id,user_id) DO NOTHING;
END;

CREATE TRIGGER staff_chat_intern_revoke AFTER DELETE ON staff_intern_grants
WHEN NOT EXISTS (SELECT 1 FROM staff_chat_users WHERE user_id=OLD.user_id)
BEGIN
  DELETE FROM members WHERE group_id='68c7a63d-91c0-407e-9492-49ad9fcb236a' AND user_id=OLD.user_id;
END;
