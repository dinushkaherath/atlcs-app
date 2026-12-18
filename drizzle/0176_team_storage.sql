CREATE TABLE team_storage_snapshot (
  id INTEGER PRIMARY KEY CHECK (id=1),
  scanned_at INTEGER NOT NULL,
  media_bytes INTEGER NOT NULL,
  songbase_bytes INTEGER NOT NULL,
  recording_sizes TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE staff_event_reviews ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
