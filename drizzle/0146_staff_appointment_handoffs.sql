CREATE TABLE staff_appointment_handoffs (
 id TEXT PRIMARY KEY NOT NULL,
 entry_id TEXT NOT NULL UNIQUE REFERENCES staff_entries(id) ON DELETE CASCADE,
 sender TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 recipient TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 entry_revision INTEGER NOT NULL,
 accepted INTEGER NOT NULL DEFAULT 0,
 CHECK(sender<>recipient)
);
CREATE INDEX staff_handoff_recipient ON staff_appointment_handoffs(recipient);
CREATE TRIGGER staff_handoff_invalidate AFTER UPDATE ON staff_entries
BEGIN
 DELETE FROM staff_appointment_handoffs WHERE entry_id=NEW.id;
END;
CREATE TABLE staff_appointment_transfers (
 id TEXT PRIMARY KEY NOT NULL,
 entry_id TEXT NOT NULL REFERENCES staff_entries(id) ON DELETE CASCADE,
 sender TEXT NOT NULL,
 recipient TEXT NOT NULL,
 CHECK(sender<>recipient)
);
CREATE TRIGGER staff_transfer_apply AFTER INSERT ON staff_appointment_transfers
BEGIN
 INSERT INTO staff_weeks(user_id,term_id,week,revision)
 SELECT NEW.recipient,term_id,week,1 FROM staff_entries WHERE id=NEW.entry_id
 ON CONFLICT(user_id,term_id,week) DO UPDATE SET revision=revision+1;
 UPDATE staff_weeks SET revision=revision+1 WHERE (user_id,term_id,week) IN
 (SELECT user_id,term_id,week FROM staff_entries WHERE id=NEW.entry_id);
 UPDATE staff_entries SET
 additional_staff=(SELECT json_group_array(value) FROM (
   SELECT value FROM json_each(additional_staff) WHERE value NOT IN (NEW.sender,NEW.recipient)
   UNION ALL SELECT NEW.recipient WHERE user_id<>NEW.sender)),
 user_id=CASE WHEN user_id=NEW.sender THEN NEW.recipient ELSE user_id END,
 revision=revision+1,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.entry_id;
END;
CREATE TRIGGER staff_handoff_accept AFTER UPDATE OF accepted ON staff_appointment_handoffs WHEN NEW.accepted=1
BEGIN
 INSERT INTO staff_appointment_transfers(id,entry_id,sender,recipient) VALUES(NEW.id,NEW.entry_id,NEW.sender,NEW.recipient);
END;
DROP TRIGGER staff_appointment_pickup_add;
DROP TRIGGER staff_appointment_pickup_remove;
ALTER TABLE staff_appointment_pickups ADD COLUMN sender TEXT;
-- The earlier pickup kept both participants on the schedule. With only two participants the source is unambiguous.
INSERT INTO staff_appointment_transfers(id,entry_id,sender,recipient)
 SELECT p.entry_id,p.entry_id,e.user_id,p.staff_id FROM staff_appointment_pickups p JOIN staff_entries e ON e.id=p.entry_id
 WHERE e.user_id<>p.staff_id AND json_array_length(e.additional_staff)=1 AND json_extract(e.additional_staff,'$[0]')=p.staff_id;
CREATE TRIGGER staff_appointment_pickup_add AFTER INSERT ON staff_appointment_pickups
BEGIN
 INSERT INTO staff_appointment_transfers(id,entry_id,sender,recipient)
 SELECT NEW.entry_id,NEW.entry_id,COALESCE(NEW.sender,e.user_id),NEW.staff_id FROM staff_entries e WHERE e.id=NEW.entry_id;
END;
