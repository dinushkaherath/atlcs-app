-- Preserve child rows before dropping the parent and its three indexes.
CREATE TABLE staff_saved_links AS SELECT * FROM staff_entry_students;
DROP TABLE staff_entry_students;
CREATE TABLE staff_saved_entries AS
 SELECT e.*, (e.start_minute<240 AND e.end_minute<=240 AND w.submitted_at IS NULL
 AND date(e.date,'-1 day')>=date(t.start_date,printf('+%d days',(e.week-1)*7))) AS shift_day
 FROM staff_entries e JOIN staff_terms t ON t.id=e.term_id
 JOIN staff_weeks w USING(user_id,term_id,week);
DROP TABLE staff_entries;
CREATE TABLE staff_entries (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, term_id TEXT NOT NULL, week INTEGER NOT NULL,
 date TEXT NOT NULL, start_minute INTEGER NOT NULL CHECK(start_minute BETWEEN 240 AND 1675 AND start_minute%5=0 OR legacy_interval=printf('%d/%d',start_minute,end_minute)),
 end_minute INTEGER NOT NULL CHECK(end_minute>start_minute AND end_minute<=1680 AND end_minute%5=0),
 category_id TEXT NOT NULL, title TEXT NOT NULL, note TEXT NOT NULL, person TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('planned','done','tardy','absent')),
 source TEXT NOT NULL CHECK(source IN ('manual','template')),
 event_id TEXT REFERENCES hub_events(id) ON DELETE SET NULL,
 revision INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 legacy_interval TEXT NOT NULL DEFAULT '',
 FOREIGN KEY(user_id,term_id,week) REFERENCES staff_weeks(user_id,term_id,week) ON DELETE CASCADE
);
CREATE INDEX staff_entries_by_week ON staff_entries(user_id,term_id,week);
CREATE INDEX staff_entries_by_date ON staff_entries(date);
-- A published occurrence can be logged at most once in each staff member's calendar.
CREATE UNIQUE INDEX staff_one_entry_per_event ON staff_entries(user_id,event_id) WHERE event_id IS NOT NULL;

INSERT INTO staff_entries SELECT id,user_id,term_id,week,
 CASE WHEN shift_day THEN date(date,'-1 day') ELSE date END,start_minute+1440*shift_day,end_minute+1440*shift_day,
 category_id,title,note,person,status,source,event_id,revision,updated_at,
 CASE WHEN start_minute<240 AND NOT shift_day THEN printf('%d/%d',start_minute,end_minute) ELSE '' END FROM staff_saved_entries;
DROP TABLE staff_saved_entries;
CREATE TABLE staff_entry_students (
 entry_id TEXT NOT NULL REFERENCES staff_entries(id) ON DELETE CASCADE,
 student_id TEXT NOT NULL REFERENCES staff_students(id) ON DELETE CASCADE,
 PRIMARY KEY(entry_id,student_id)
);
CREATE INDEX staff_entries_by_student ON staff_entry_students(student_id);
INSERT INTO staff_entry_students SELECT * FROM staff_saved_links;
DROP TABLE staff_saved_links;
UPDATE staff_template_blocks SET weekday=(weekday+6)%7,start_minute=start_minute+1440,end_minute=end_minute+1440
 WHERE start_minute<240 AND end_minute<=240;

-- Only the exceptions carried across the rebuild may retain a legacy interval.
CREATE TRIGGER staff_no_new_legacy_interval BEFORE INSERT ON staff_entries
WHEN NEW.legacy_interval<>''
BEGIN SELECT RAISE(ABORT,'Invalid staff day interval'); END;
CREATE TRIGGER staff_keep_legacy_interval BEFORE UPDATE OF legacy_interval ON staff_entries
WHEN NEW.legacy_interval<>'' AND NEW.legacy_interval<>OLD.legacy_interval
BEGIN SELECT RAISE(ABORT,'Invalid staff day interval'); END;
