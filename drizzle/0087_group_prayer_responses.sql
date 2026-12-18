CREATE TABLE group_prayer_responses (
  prayer_id TEXT NOT NULL REFERENCES group_prayers(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  count INTEGER NOT NULL CHECK(count>=0),
  last_prayed INTEGER NOT NULL,
  PRIMARY KEY(prayer_id,user_id)
);
CREATE INDEX group_prayer_responses_user ON group_prayer_responses(user_id);

DROP TRIGGER prayer_chat_post;
CREATE TRIGGER prayer_chat_post AFTER INSERT ON group_prayers BEGIN
  INSERT INTO messages(group_id,user_id,body,created,fellowship_id)
    VALUES (NEW.group_id,NEW.user_id,NEW.body,NEW.created,NEW.id);
END;
UPDATE messages SET body=(SELECT body FROM group_prayers WHERE id=messages.fellowship_id)
WHERE deleted_at IS NULL AND EXISTS(SELECT 1 FROM group_prayers WHERE id=messages.fellowship_id);

CREATE TRIGGER prayer_response_added AFTER INSERT ON group_prayer_responses BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.prayer_id AND deleted_at IS NULL
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.prayer_id AND deleted_at IS NULL;
END;
CREATE TRIGGER prayer_response_changed AFTER UPDATE OF count ON group_prayer_responses WHEN NEW.count<>OLD.count BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.prayer_id AND deleted_at IS NULL
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.prayer_id AND deleted_at IS NULL;
END;
CREATE TRIGGER prayer_response_deleted AFTER DELETE ON group_prayer_responses
WHEN EXISTS(SELECT 1 FROM messages m JOIN groups g ON g.id=m.group_id WHERE fellowship_id=OLD.prayer_id AND deleted_at IS NULL) BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=OLD.prayer_id AND deleted_at IS NULL
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=OLD.prayer_id AND deleted_at IS NULL;
END;
