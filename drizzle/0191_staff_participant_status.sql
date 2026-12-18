-- Each staff member added to a shared activity marks their own Absent, Tardy or Done.
-- The organizer's status stays on staff_entries; participants without a row are Planned.
-- revision counts the participant's own status changes and is added to the activity's
-- revision in the participant's projection, so both kinds of change are revision-checked.
CREATE TABLE staff_entry_participants (
  entry_id TEXT NOT NULL REFERENCES staff_entries(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('planned','done','tardy','absent')),
  revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(entry_id,user_id)
) WITHOUT ROWID;
--> statement-breakpoint
-- Keep what participants saw before: the organizer's status was shown to everyone.
INSERT INTO staff_entry_participants(entry_id,user_id,status,revision)
SELECT e.id,p.value,e.status,0 FROM staff_entries e JOIN json_each(e.additional_staff) p
WHERE e.additional_staff<>'[]' AND e.status<>'planned' AND EXISTS(SELECT 1 FROM accounts WHERE user_id=p.value)
ON CONFLICT(entry_id,user_id) DO NOTHING;
--> statement-breakpoint
CREATE TRIGGER staff_entry_participants_removed AFTER UPDATE OF additional_staff ON staff_entries
BEGIN
  DELETE FROM staff_entry_participants WHERE entry_id=NEW.id
    AND user_id NOT IN (SELECT value FROM json_each(NEW.additional_staff));
END;
--> statement-breakpoint
DROP VIEW staff_schedule_entries;
--> statement-breakpoint
CREATE VIEW staff_schedule_entries AS
SELECT e.id,e.user_id,e.user_id AS organizer_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,e.note,e.person,e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff FROM staff_entries e
UNION ALL
SELECT e.id,p.value,e.user_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,'','',COALESCE(s.status,'planned'),e.source,e.event_id,e.revision+COALESCE(s.revision,0),e.updated_at,e.additional_staff
FROM staff_entries e JOIN json_each(e.additional_staff) p
LEFT JOIN staff_entry_participants s ON s.entry_id=e.id AND s.user_id=p.value
WHERE e.additional_staff<>'[]';
