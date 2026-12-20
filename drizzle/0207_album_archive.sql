-- Archiving a shared album moves its original photos and videos to the connected Google Drive, one folder per album
-- with the original file names and an album.csv of captions, dates, tags and comments. Previews and display copies
-- stay in R2, so the album still opens quickly in the app; originals stream from Drive through the Worker.
ALTER TABLE shared_albums ADD COLUMN archived_at INTEGER;
--> statement-breakpoint
ALTER TABLE shared_albums ADD COLUMN archived_by TEXT;
--> statement-breakpoint
-- The album's Drive folder, its album.csv file, a hash of the CSV last written and when it was last checked.
ALTER TABLE shared_albums ADD COLUMN archive_folder TEXT;
--> statement-breakpoint
ALTER TABLE shared_albums ADD COLUMN archive_index TEXT;
--> statement-breakpoint
ALTER TABLE shared_albums ADD COLUMN archive_hash TEXT;
--> statement-breakpoint
ALTER TABLE shared_albums ADD COLUMN archive_checked_at INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
-- One row per original being moved or moved, keyed by the item's R2 object key (like media_drive). With drive_id the
-- R2 copy is deleted; without one the move is under way in `session`. Rows whose item is gone are removed from Drive by the cron.
CREATE TABLE shared_album_drive(
  key TEXT PRIMARY KEY,
  album_id TEXT NOT NULL,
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
--> statement-breakpoint
CREATE INDEX shared_album_drive_album ON shared_album_drive(album_id);
--> statement-breakpoint
CREATE INDEX shared_albums_archived ON shared_albums(archived_at) WHERE archived_at IS NOT NULL;
