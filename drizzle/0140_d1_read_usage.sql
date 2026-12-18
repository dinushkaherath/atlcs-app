-- Staff calendar reads used to scan every staff entry for shared staff on each query.
-- Only entries with additional staff enter the second branch, through a partial index.
CREATE INDEX staff_entries_shared ON staff_entries(term_id) WHERE additional_staff<>'[]';
--> statement-breakpoint
DROP VIEW staff_schedule_entries;
--> statement-breakpoint
CREATE VIEW staff_schedule_entries AS
SELECT e.id,e.user_id,e.user_id AS organizer_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,e.note,e.person,e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff FROM staff_entries e
UNION ALL
SELECT e.id,p.value,e.user_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,'','',e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff
FROM staff_entries e JOIN json_each(e.additional_staff) p WHERE e.additional_staff<>'[]';
