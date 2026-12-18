ALTER TABLE staff_settings ADD COLUMN pickup_gender TEXT NOT NULL DEFAULT '';
CREATE TABLE staff_appointment_pickups (
 entry_id TEXT PRIMARY KEY NOT NULL REFERENCES staff_entries(id) ON DELETE CASCADE,
 staff_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE
);
CREATE TRIGGER staff_appointment_pickup_add AFTER INSERT ON staff_appointment_pickups
BEGIN
 UPDATE staff_entries SET additional_staff=CASE WHEN NEW.staff_id IN (SELECT value FROM json_each(additional_staff))
   THEN additional_staff ELSE json_insert(additional_staff,'$[#]',NEW.staff_id) END,
   revision=revision+1,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE id=NEW.entry_id;
 UPDATE staff_weeks SET revision=revision+1 WHERE (user_id,term_id,week) IN
   (SELECT user_id,term_id,week FROM staff_entries WHERE id=NEW.entry_id);
END;
CREATE TRIGGER staff_appointment_pickup_remove AFTER UPDATE OF additional_staff ON staff_entries
BEGIN
 DELETE FROM staff_appointment_pickups WHERE entry_id=NEW.id AND staff_id NOT IN (SELECT value FROM json_each(NEW.additional_staff));
END;
