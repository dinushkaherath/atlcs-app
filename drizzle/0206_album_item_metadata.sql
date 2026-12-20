-- Editable details for shared album items, with the details first recorded kept as a backup.
-- original_* hold the file name, date taken and camera as they were when the item was added; they are filled by a
-- trigger (so every Worker records them) and cannot be changed afterwards. The original file is never changed.
ALTER TABLE shared_album_items ADD COLUMN original_name TEXT;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN original_taken_at INTEGER;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN original_camera TEXT;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN metadata_edited_at INTEGER;
--> statement-breakpoint
ALTER TABLE shared_album_items ADD COLUMN metadata_edited_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
UPDATE shared_album_items SET original_name=name,original_taken_at=taken_at,original_camera=camera WHERE original_name IS NULL;
--> statement-breakpoint
CREATE TRIGGER shared_album_items_originals AFTER INSERT ON shared_album_items WHEN NEW.original_name IS NULL BEGIN
 UPDATE shared_album_items SET original_name=NEW.name,original_taken_at=NEW.taken_at,original_camera=NEW.camera WHERE id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER shared_album_items_originals_kept BEFORE UPDATE OF original_name,original_taken_at,original_camera ON shared_album_items
 WHEN OLD.original_name IS NOT NULL AND (NEW.original_name IS NOT OLD.original_name OR NEW.original_taken_at IS NOT OLD.original_taken_at
  OR NEW.original_camera IS NOT OLD.original_camera) BEGIN
 SELECT RAISE(ABORT,'The original details are kept as first recorded.');
END;
