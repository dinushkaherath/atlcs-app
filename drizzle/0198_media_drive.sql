-- Uploaded video copies of YouTube recordings are kept in the connected Google Drive and used only for downloads;
-- the app plays YouTube. `key` is the ACS media key in /api/media/content/<key>. A row with drive_id is moved
-- (the R2 copy is deleted); without one, the move is under way in `session`, with `sent` bytes accepted by Google.
CREATE TABLE media_drive(
  key TEXT PRIMARY KEY,
  size INTEGER NOT NULL CHECK(size>0),
  mime TEXT NOT NULL,
  drive_id TEXT,
  md5 TEXT,
  session TEXT,
  sent INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at INTEGER NOT NULL,
  moved_at INTEGER
);
CREATE INDEX media_drive_pending ON media_drive(lease_until) WHERE drive_id IS NULL;
