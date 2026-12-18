CREATE TABLE IF NOT EXISTS recording_uploads (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  part_size INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'open'
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS recording_uploads_expires ON recording_uploads(expires);
