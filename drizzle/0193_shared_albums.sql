-- Shared albums: a staff member creates an album and adds the people who may view, upload or manage it.
-- `audience` 'community' lets every approved community member view; uploading always needs a listed role.
CREATE TABLE shared_albums(
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
 description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=1000),
 audience TEXT NOT NULL DEFAULT 'members' CHECK(audience IN ('members','community')),
 -- An account deletion leaves the album to its other managers and administrators.
 owner_id TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 cover_item_id TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE shared_album_members(
 album_id TEXT NOT NULL REFERENCES shared_albums(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('viewer','contributor','manager')),
 added_by TEXT REFERENCES accounts(user_id) ON DELETE SET NULL,
 added_at INTEGER NOT NULL,
 PRIMARY KEY(album_id,user_id)
);
--> statement-breakpoint
CREATE INDEX shared_album_members_user ON shared_album_members(user_id);
--> statement-breakpoint
-- The original bytes are kept as uploaded. `thumb_key` is a small JPEG preview made on the uploader's device.
-- Deleting an account deletes that person's uploads.
CREATE TABLE shared_album_items(
 id TEXT PRIMARY KEY,
 album_id TEXT NOT NULL REFERENCES shared_albums(id) ON DELETE CASCADE,
 uploader_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 object_key TEXT NOT NULL UNIQUE,
 thumb_key TEXT UNIQUE,
 name TEXT NOT NULL,
 caption TEXT NOT NULL DEFAULT '',
 mime TEXT NOT NULL,
 size INTEGER NOT NULL,
 width INTEGER,
 height INTEGER,
 taken_at INTEGER,
 created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX shared_album_items_album ON shared_album_items(album_id,created_at DESC,id DESC);
--> statement-breakpoint
CREATE INDEX shared_album_items_uploader ON shared_album_items(uploader_id);
--> statement-breakpoint
CREATE TRIGGER shared_album_items_delete AFTER DELETE ON shared_album_items BEGIN
 INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.object_key);
 INSERT OR IGNORE INTO pending_media_deletions(id) SELECT OLD.thumb_key WHERE OLD.thumb_key IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER shared_album_thumb_replace AFTER UPDATE OF thumb_key ON shared_album_items
 WHEN OLD.thumb_key IS NOT NULL AND OLD.thumb_key IS NOT NEW.thumb_key BEGIN
 INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.thumb_key);
END;
--> statement-breakpoint
-- Videos too large for one request go up in parts. Unfinished uploads expire a day after their last part.
CREATE TABLE shared_album_uploads(
 id TEXT PRIMARY KEY,
 album_id TEXT NOT NULL REFERENCES shared_albums(id) ON DELETE CASCADE,
 owner_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 mime TEXT NOT NULL,
 size INTEGER NOT NULL,
 part_size INTEGER NOT NULL,
 upload_id TEXT NOT NULL,
 width INTEGER,
 height INTEGER,
 taken_at INTEGER,
 created_at INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE shared_album_upload_parts(
 upload TEXT NOT NULL REFERENCES shared_album_uploads(id) ON DELETE CASCADE,
 part INTEGER NOT NULL,
 etag TEXT NOT NULL,
 PRIMARY KEY(upload,part)
);
--> statement-breakpoint
-- Offer the albums from More, keeping any existing link and the 35-link limit.
UPDATE more_resources
SET links = json_insert(links, '$[#]', json_object(
  'title', 'Shared albums',
  'href', '#albums',
  'description', 'Photos and videos shared by ACS teams and groups'
)), revision = '6f1d2c3a-8b4e-4f7a-9c2d-1e5b7a9d3c40'
WHERE id=1 AND json_array_length(links)<35 AND NOT EXISTS (
  SELECT 1 FROM json_each(more_resources.links)
  WHERE json_extract(value, '$.href') = '#albums'
);
