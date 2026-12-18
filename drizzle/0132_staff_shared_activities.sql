ALTER TABLE staff_entries ADD COLUMN additional_staff TEXT NOT NULL DEFAULT '[]'
  CHECK(json_valid(additional_staff) AND json_type(additional_staff)='array');

-- One underlying activity and one set of student attendance records, projected onto each staff calendar.
CREATE VIEW staff_schedule_entries AS
SELECT e.id,e.user_id,e.user_id AS organizer_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute,e.category_id,
  e.title,e.note,e.person,e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff FROM staff_entries e
UNION ALL
SELECT e.id,p.value,e.user_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute,e.category_id,
  e.title,'','',e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff
FROM staff_entries e JOIN json_each(e.additional_staff) p;

CREATE TRIGGER staff_shared_insert BEFORE INSERT ON staff_entries WHEN NEW.additional_staff<>'[]'
BEGIN
  SELECT RAISE(ABORT,'Shared staff week submitted') WHERE EXISTS (
    SELECT 1 FROM staff_weeks WHERE term_id=NEW.term_id AND week=NEW.week AND submitted_at IS NOT NULL
      AND user_id IN (SELECT value FROM json_each(NEW.additional_staff)));
END;
CREATE TRIGGER staff_shared_update BEFORE UPDATE ON staff_entries WHEN (OLD.additional_staff<>'[]' OR NEW.additional_staff<>'[]')
  AND NOT EXISTS (SELECT 1 FROM json_each(OLD.additional_staff) p WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id=p.value))
BEGIN
  SELECT RAISE(ABORT,'Shared staff week submitted') WHERE EXISTS (
    SELECT 1 FROM staff_weeks WHERE term_id=NEW.term_id AND week=NEW.week AND submitted_at IS NOT NULL
      AND user_id IN (SELECT value FROM json_each(OLD.additional_staff) UNION SELECT value FROM json_each(NEW.additional_staff)));
END;
CREATE TRIGGER staff_shared_delete BEFORE DELETE ON staff_entries WHEN OLD.additional_staff<>'[]'
BEGIN
  SELECT RAISE(ABORT,'Shared staff week submitted') WHERE EXISTS (SELECT 1 FROM accounts WHERE user_id=OLD.user_id)
    AND EXISTS (SELECT 1 FROM staff_weeks WHERE term_id=OLD.term_id AND week=OLD.week AND submitted_at IS NOT NULL
      AND user_id IN (SELECT value FROM json_each(OLD.additional_staff)));
  UPDATE staff_weeks SET revision=revision+1 WHERE term_id=OLD.term_id AND week=OLD.week
    AND user_id IN (SELECT value FROM json_each(OLD.additional_staff));
END;
CREATE TRIGGER staff_shared_insert_weeks AFTER INSERT ON staff_entries WHEN NEW.additional_staff<>'[]'
BEGIN
  INSERT INTO staff_weeks(user_id,term_id,week,revision)
    SELECT value,NEW.term_id,NEW.week,1 FROM json_each(NEW.additional_staff) WHERE true
    ON CONFLICT(user_id,term_id,week) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER staff_shared_update_weeks AFTER UPDATE ON staff_entries WHEN OLD.additional_staff<>'[]' OR NEW.additional_staff<>'[]'
BEGIN
  UPDATE staff_weeks SET revision=revision+1 WHERE term_id=OLD.term_id AND week=OLD.week
    AND user_id IN (SELECT value FROM json_each(OLD.additional_staff));
  INSERT INTO staff_weeks(user_id,term_id,week,revision)
    SELECT value,NEW.term_id,NEW.week,1 FROM json_each(NEW.additional_staff)
    WHERE value NOT IN (SELECT value FROM json_each(OLD.additional_staff))
    ON CONFLICT(user_id,term_id,week) DO UPDATE SET revision=revision+1;
END;

CREATE TRIGGER staff_shared_account_cleanup AFTER DELETE ON accounts
BEGIN
  UPDATE staff_weeks SET revision=revision+1 WHERE (user_id,term_id,week) IN
    (SELECT user_id,term_id,week FROM staff_entries WHERE OLD.user_id IN (SELECT value FROM json_each(additional_staff)));
  UPDATE staff_entries SET additional_staff=(SELECT json_group_array(value) FROM json_each(additional_staff) WHERE value<>OLD.user_id),
    revision=revision+1 WHERE OLD.user_id IN (SELECT value FROM json_each(additional_staff));
END;

CREATE TRIGGER staff_shared_event_insert BEFORE INSERT ON staff_entries WHEN NEW.event_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'Shared event already logged') WHERE EXISTS (SELECT 1 FROM staff_schedule_entries e
    WHERE e.event_id=NEW.event_id AND e.id<>NEW.id AND (e.user_id=NEW.user_id OR e.user_id IN (SELECT value FROM json_each(NEW.additional_staff))));
END;

CREATE TRIGGER staff_shared_event_update BEFORE UPDATE OF event_id,additional_staff ON staff_entries WHEN NEW.event_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'Shared event already logged') WHERE EXISTS (SELECT 1 FROM staff_schedule_entries e
    WHERE e.event_id=NEW.event_id AND e.id<>NEW.id AND (e.user_id=NEW.user_id OR e.user_id IN (SELECT value FROM json_each(NEW.additional_staff))));
END;
