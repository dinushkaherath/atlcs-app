ALTER TABLE staff_library ADD COLUMN object_key TEXT;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN digest TEXT;
--> statement-breakpoint
CREATE INDEX library_digest ON staff_library(digest) WHERE digest IS NOT NULL;
--> statement-breakpoint
CREATE INDEX library_object ON staff_library(object_key) WHERE object_key IS NOT NULL;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN modified_at INTEGER;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN edit_op TEXT;
--> statement-breakpoint
CREATE TABLE library_text_changes(
 file_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 op TEXT NOT NULL,
 PRIMARY KEY(file_id,revision)
);
--> statement-breakpoint
CREATE TRIGGER library_record_edit AFTER UPDATE OF revision ON staff_library WHEN NEW.kind='document'
BEGIN
 INSERT INTO library_text_changes VALUES(NEW.id,NEW.revision,coalesce(NEW.edit_op,'[]'));
 DELETE FROM library_text_changes WHERE file_id=NEW.id AND revision<=NEW.revision-32;
END;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN packed_bytes INTEGER;
