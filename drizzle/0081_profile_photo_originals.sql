CREATE TABLE profile_photo_originals (
  user_id TEXT PRIMARY KEY REFERENCES profile_avatars(user_id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size > 0),
  FOREIGN KEY (user_id) REFERENCES accounts(user_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TRIGGER profile_photo_original_deleted AFTER DELETE ON profile_photo_originals
BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.object_key);
END;
--> statement-breakpoint
CREATE TRIGGER profile_photo_preview_replaced AFTER UPDATE OF photo ON profile_avatars
WHEN OLD.photo <> NEW.photo
BEGIN
  DELETE FROM profile_photo_originals WHERE user_id=OLD.user_id;
END;
