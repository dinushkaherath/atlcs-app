-- Keep each recorded prayer's time, independently of the cooldown timestamp.
-- Older counts have no recoverable individual timestamps and remain unchanged.
CREATE TABLE group_prayer_times (
  id INTEGER PRIMARY KEY,
  prayer_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  prayed_at INTEGER NOT NULL,
  FOREIGN KEY(prayer_id,user_id) REFERENCES group_prayer_responses(prayer_id,user_id) ON DELETE CASCADE
);
CREATE INDEX group_prayer_times_response ON group_prayer_times(prayer_id,user_id,id);
CREATE INDEX group_prayer_times_user ON group_prayer_times(user_id);

CREATE TRIGGER prayer_time_added AFTER INSERT ON group_prayer_responses
WHEN NEW.count=1 BEGIN
  INSERT INTO group_prayer_times(prayer_id,user_id,prayed_at) VALUES (NEW.prayer_id,NEW.user_id,NEW.last_prayed);
END;
CREATE TRIGGER prayer_time_incremented AFTER UPDATE OF count ON group_prayer_responses
WHEN NEW.count=OLD.count+1 BEGIN
  INSERT INTO group_prayer_times(prayer_id,user_id,prayed_at) VALUES (NEW.prayer_id,NEW.user_id,NEW.last_prayed);
END;
CREATE TRIGGER prayer_time_undone AFTER UPDATE OF count ON group_prayer_responses
WHEN NEW.count=OLD.count-1 BEGIN
  DELETE FROM group_prayer_times WHERE id=(SELECT id FROM group_prayer_times
    WHERE prayer_id=NEW.prayer_id AND user_id=NEW.user_id ORDER BY id DESC LIMIT 1);
END;
