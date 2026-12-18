ALTER TABLE group_prayers ADD COLUMN answered_at INTEGER;

CREATE TRIGGER prayer_answer_changed AFTER UPDATE OF answered_at ON group_prayers
WHEN NEW.answered_at IS NOT OLD.answered_at BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.id AND deleted_at IS NULL
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.id AND deleted_at IS NULL;
END;
