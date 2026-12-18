-- Upper Room headcount: who is on the weekly list, in which group, brother or sister, and
-- the school year they were new. Team is everyone with a staff role (gender kept in staff_settings).
ALTER TABLE staff_students ADD COLUMN headcount_group TEXT NOT NULL DEFAULT '' CHECK(headcount_group IN ('','gt','college','community','team'));
--> statement-breakpoint
ALTER TABLE staff_students ADD COLUMN gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','brother','sister'));
--> statement-breakpoint
ALTER TABLE staff_students ADD COLUMN new_school_year INTEGER CHECK(new_school_year IS NULL OR new_school_year BETWEEN 2000 AND 2100);
--> statement-breakpoint
-- Taken off the weekly list; the group is kept so past weeks still count them.
ALTER TABLE staff_students ADD COLUMN headcount_removed_at INTEGER;
--> statement-breakpoint
ALTER TABLE staff_settings ADD COLUMN headcount_gender TEXT NOT NULL DEFAULT '' CHECK(headcount_gender IN ('','brother','sister'));
--> statement-breakpoint
CREATE INDEX staff_students_headcount ON staff_students(headcount_group) WHERE headcount_group<>'';
--> statement-breakpoint
-- A repeating event's series id (or a one-time event's id) that uses the grouped headcount roll call.
CREATE TABLE event_headcounts (
  scope_id TEXT PRIMARY KEY,
  enabled_at INTEGER NOT NULL,
  enabled_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL
);
--> statement-breakpoint
-- What a check-in counted as that week (group, brother/sister, New), like the sheet's weekly tabs,
-- so later group changes do not rewrite past weeks.
ALTER TABLE hub_event_attendance ADD COLUMN headcount_group TEXT CHECK(headcount_group IS NULL OR headcount_group IN ('gt','college','community','team'));
--> statement-breakpoint
ALTER TABLE hub_event_attendance ADD COLUMN headcount_gender TEXT CHECK(headcount_gender IS NULL OR headcount_gender IN ('','brother','sister'));
--> statement-breakpoint
ALTER TABLE hub_event_attendance ADD COLUMN headcount_new INTEGER CHECK(headcount_new IS NULL OR headcount_new IN (0,1));
