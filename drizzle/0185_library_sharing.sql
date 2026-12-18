-- Who can open each Library item. NULL inherits from the folder above; the top of the Library gives staff editing.
ALTER TABLE staff_library ADD COLUMN staff_access TEXT CHECK(staff_access IS NULL OR staff_access IN ('editor','commenter','viewer','none'));
--> statement-breakpoint
-- A link that opens the item (and, for a folder, everything inside it) without being added by name.
ALTER TABLE staff_library ADD COLUMN link_token TEXT;
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN link_access TEXT CHECK(link_access IS NULL OR link_access IN ('accounts','public'));
--> statement-breakpoint
ALTER TABLE staff_library ADD COLUMN link_role TEXT CHECK(link_role IS NULL OR link_role IN ('viewer','commenter','editor'));
--> statement-breakpoint
CREATE UNIQUE INDEX staff_library_link ON staff_library(link_token) WHERE link_token IS NOT NULL;
--> statement-breakpoint
CREATE TABLE library_shares(
 item_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')),
 shared_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(item_id,user_id)
);
--> statement-breakpoint
CREATE INDEX library_shares_user ON library_shares(user_id);
--> statement-breakpoint
-- New history entries for sharing, comments, holds and recorded opens. A CHECK cannot change in place.
CREATE TABLE library_activity_next(
 id INTEGER PRIMARY KEY,
 item_id TEXT NOT NULL REFERENCES staff_library(id) ON DELETE CASCADE,
 actor_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 action TEXT NOT NULL CHECK(action IN ('create','upload','edit','rename','move','trash','restore','revert','share','comment','import','hold','release','view','download')),
 item_name TEXT NOT NULL,
 detail TEXT CHECK(detail IS NULL OR json_valid(detail)),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 session INTEGER,
 UNIQUE(item_id,actor_id,session)
);
--> statement-breakpoint
INSERT INTO library_activity_next SELECT id,item_id,actor_id,action,item_name,detail,created_at,updated_at,session FROM library_activity;
--> statement-breakpoint
DROP TABLE library_activity;
--> statement-breakpoint
ALTER TABLE library_activity_next RENAME TO library_activity;
