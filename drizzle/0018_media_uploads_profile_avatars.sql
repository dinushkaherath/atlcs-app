CREATE TABLE profile_avatars (
  user_id TEXT PRIMARY KEY REFERENCES profiles(user_id) ON DELETE CASCADE,
  emoji TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TRIGGER media_items_replace_uploads AFTER UPDATE OF video,audio ON media_items
BEGIN
  INSERT OR IGNORE INTO pending_media_deletions
    SELECT substr(OLD.video,20) WHERE OLD.video GLOB '/api/media/content/*' AND OLD.video<>NEW.video;
  INSERT OR IGNORE INTO pending_media_deletions
    SELECT substr(OLD.audio,20) WHERE OLD.audio GLOB '/api/media/content/*' AND OLD.audio<>NEW.audio;
END;
--> statement-breakpoint
CREATE TRIGGER media_items_remove_uploads AFTER DELETE ON media_items
BEGIN
  INSERT OR IGNORE INTO pending_media_deletions
    SELECT substr(OLD.video,20) WHERE OLD.video GLOB '/api/media/content/*';
  INSERT OR IGNORE INTO pending_media_deletions
    SELECT substr(OLD.audio,20) WHERE OLD.audio GLOB '/api/media/content/*';
END;
