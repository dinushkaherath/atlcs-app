ALTER TABLE staff_entries ADD COLUMN overnight_minutes INTEGER NOT NULL DEFAULT 0
 CHECK(overnight_minutes=0 OR (end_minute=1680 AND overnight_minutes>0 AND overnight_minutes%5=0
 AND end_minute+overnight_minutes-start_minute<=1440));
--> statement-breakpoint
DROP VIEW staff_schedule_entries;
--> statement-breakpoint
CREATE VIEW staff_schedule_entries AS
SELECT e.id,e.user_id,e.user_id AS organizer_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,e.note,e.person,e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff FROM staff_entries e
UNION ALL
SELECT e.id,p.value,e.user_id,e.term_id,e.week,e.date,e.start_minute,e.end_minute+e.overnight_minutes AS end_minute,e.category_id,
  e.title,'','',e.status,e.source,e.event_id,e.revision,e.updated_at,e.additional_staff
FROM staff_entries e JOIN json_each(e.additional_staff) p;
