-- Shortcuts, colors, labels, stars, thumbnails, legal holds, storage limits and trash retention.
-- A shortcut is stored like a link, with format 'shortcut' and content {target}. The format CHECK cannot change in place.
DROP INDEX staff_library_names;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN format_next TEXT CHECK(format_next IS NULL OR format_next IN ('text','schedule','link','shortcut'));
--> statement-breakpoint
UPDATE staff_library SET format_next=format WHERE format IS NOT NULL;
--> statement-breakpoint
ALTER TABLE staff_library DROP COLUMN format;
--> statement-breakpoint
ALTER TABLE staff_library RENAME COLUMN format_next TO format;
--> statement-breakpoint
CREATE UNIQUE INDEX staff_library_names ON staff_library(ifnull(parent,''),name,bytes IS NULL,ifnull(kind,''),ifnull(format,'')) WHERE trashed_at IS NULL;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN color TEXT CHECK(color IS NULL OR color IN ('red','orange','yellow','green','teal','blue','purple','pink','gray'));
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN labels TEXT CHECK(labels IS NULL OR (json_valid(labels) AND json_type(labels)='array'));
--> statement-breakpoint
-- A picture's small preview is kept beside it in R2 as staff-library-thumb-<id> (JPEG).
ALTER TABLE staff_library ADD COLUMN thumbnail INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
-- Items on hold cannot go to trash, be deleted or lose earlier versions, and neither can anything inside them.
ALTER TABLE staff_library ADD COLUMN held_at INTEGER;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN held_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN hold_note TEXT CHECK(hold_note IS NULL OR length(hold_note)<=300);
--> statement-breakpoint
CREATE TABLE library_stars(
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 item_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(user_id,item_id)
);
--> statement-breakpoint
CREATE INDEX library_stars_item ON library_stars(item_id);
--> statement-breakpoint
-- One row of Library rules set by administrators. NULL means no limit or no automatic deletion.
CREATE TABLE library_policy(
 id INTEGER PRIMARY KEY CHECK(id=1),
 person_bytes INTEGER CHECK(person_bytes IS NULL OR person_bytes>0),
 trash_days INTEGER CHECK(trash_days IS NULL OR trash_days BETWEEN 7 AND 3650),
 audit_views INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER,
 updated_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL
);
--> statement-breakpoint
INSERT INTO library_policy(id) VALUES(1);
--> statement-breakpoint
CREATE TABLE library_quotas(
 user_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 bytes INTEGER CHECK(bytes IS NULL OR bytes>0)
);
