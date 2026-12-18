ALTER TABLE staff_students ADD COLUMN team_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE staff_students ADD COLUMN seat_requests TEXT NOT NULL DEFAULT '[]';
CREATE TABLE staff_student_team_members (
 student_id TEXT NOT NULL REFERENCES staff_students(id) ON DELETE CASCADE,
 staff_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 PRIMARY KEY(student_id,staff_id)
);
CREATE INDEX staff_student_team_by_member ON staff_student_team_members(staff_id,student_id);
CREATE TRIGGER staff_student_team_insert AFTER INSERT ON staff_students BEGIN
 INSERT INTO staff_student_team_members SELECT NEW.id,value FROM json_each(NEW.team_json);
END;
CREATE TRIGGER staff_student_team_update AFTER UPDATE OF team_json ON staff_students BEGIN
 DELETE FROM staff_student_team_members WHERE student_id=NEW.id;
 INSERT INTO staff_student_team_members SELECT NEW.id,a.user_id FROM json_each(NEW.team_json) j JOIN accounts a ON a.user_id=j.value;
END;
CREATE TRIGGER staff_student_team_account_delete BEFORE DELETE ON accounts BEGIN
 UPDATE staff_students SET
 assigned_staff_id=CASE WHEN assigned_staff_id=OLD.user_id THEN (
   SELECT j.value FROM json_each(team_json) j JOIN application_roles r ON r.user_id=j.value
   WHERE r.role IN ('administrator','staff','staff_coach') ORDER BY j.key LIMIT 1
 ) ELSE assigned_staff_id END,
 team_json=(SELECT json_group_array(j.value) FROM json_each(team_json) j
   WHERE j.value<>OLD.user_id AND (assigned_staff_id IS NOT OLD.user_id OR j.value IS NOT (
     SELECT k.value FROM json_each(team_json) k JOIN application_roles r ON r.user_id=k.value
     WHERE r.role IN ('administrator','staff','staff_coach') ORDER BY k.key LIMIT 1
   ))),
 seat_requests=CASE WHEN assigned_staff_id=OLD.user_id THEN '[]' ELSE
   (SELECT json_group_array(value) FROM json_each(seat_requests) WHERE value<>OLD.user_id) END,
 revision=revision+1
 WHERE assigned_staff_id=OLD.user_id OR OLD.user_id IN (SELECT value FROM json_each(team_json))
 OR OLD.user_id IN (SELECT value FROM json_each(seat_requests));
END;
