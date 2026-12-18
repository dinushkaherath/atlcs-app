ALTER TABLE hub_events ADD COLUMN archived_at INTEGER CHECK(archived_at IS NULL OR published=0);
--> statement-breakpoint
CREATE INDEX hub_events_archive ON hub_events(archived_at DESC,id) WHERE archived_at IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER preserve_archived_event_data
BEFORE DELETE ON hub_events
BEGIN
  SELECT RAISE(ABORT,'Events must be archived.');
END;
--> statement-breakpoint
CREATE TABLE hub_event_attendance (
  event_id TEXT NOT NULL REFERENCES hub_events(id) ON DELETE CASCADE,
  attendee_id TEXT NOT NULL,
  walk_in_name TEXT,
  status TEXT NOT NULL CHECK(status IN ('present','absent','unmarked')),
  revision INTEGER NOT NULL CHECK(revision>0),
  checked_in_at INTEGER,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY(event_id,attendee_id)
);
