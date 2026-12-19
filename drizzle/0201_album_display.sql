-- A display copy of a shared album photo, about 2560 pixels on its long side, made on the uploader's device.
-- The viewer shows it first and loads the original only when someone zooms in past its detail.
ALTER TABLE shared_album_items ADD COLUMN display_key TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX shared_album_items_display ON shared_album_items(display_key) WHERE display_key IS NOT NULL;
--> statement-breakpoint
DROP TRIGGER shared_album_items_delete;
--> statement-breakpoint
CREATE TRIGGER shared_album_items_delete AFTER DELETE ON shared_album_items BEGIN
 INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.object_key);
 INSERT OR IGNORE INTO pending_media_deletions(id) SELECT OLD.thumb_key WHERE OLD.thumb_key IS NOT NULL;
 INSERT OR IGNORE INTO pending_media_deletions(id) SELECT OLD.display_key WHERE OLD.display_key IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER shared_album_display_replace AFTER UPDATE OF display_key ON shared_album_items
 WHEN OLD.display_key IS NOT NULL AND OLD.display_key IS NOT NEW.display_key BEGIN
 INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.display_key);
END;
