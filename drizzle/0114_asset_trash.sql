ALTER TABLE asset_library ADD COLUMN trashed_at INTEGER;
--> statement-breakpoint
CREATE INDEX asset_library_trash_expiry ON asset_library(trashed_at) WHERE trashed_at IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER asset_trash_queue_delete AFTER DELETE ON asset_library
WHEN OLD.trashed_at IS NOT NULL AND OLD.object_key IS NOT NULL
BEGIN
 INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.object_key);
END;
