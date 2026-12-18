ALTER TABLE staff_library ADD COLUMN modified_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN edited_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN edited_at INTEGER;
--> statement-breakpoint
CREATE TABLE library_activity(
 id INTEGER PRIMARY KEY,
 item_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 actor_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 action TEXT NOT NULL CHECK(action IN ('create','upload','edit','rename','move','trash','restore','revert')),
 item_name TEXT NOT NULL,
 detail TEXT CHECK(detail IS NULL OR json_valid(detail)),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 session INTEGER,
 UNIQUE(item_id,actor_id,session)
);
--> statement-breakpoint
CREATE TABLE library_versions(
 id INTEGER PRIMARY KEY,
 file_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 content TEXT,
 object_key TEXT,
 bytes INTEGER NOT NULL,
 packed_bytes INTEGER,
 actor_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 edited_at INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 CHECK((content IS NULL)<>(object_key IS NULL))
);
--> statement-breakpoint
CREATE INDEX library_versions_file ON library_versions(file_id,id);
--> statement-breakpoint
INSERT INTO library_activity(item_id,actor_id,action,item_name,created_at,updated_at)
 SELECT id,creator,CASE WHEN bytes IS NOT NULL AND kind IS NULL THEN 'upload' ELSE 'create' END,name,created_at,created_at
 FROM staff_library ORDER BY created_at,id;
