-- Only newly shared items enter the message timeline and count as unread.
ALTER TABLE messages ADD COLUMN fellowship_id TEXT;
CREATE UNIQUE INDEX messages_fellowship ON messages(fellowship_id) WHERE fellowship_id IS NOT NULL;

CREATE TRIGGER prayer_chat_post AFTER INSERT ON group_prayers BEGIN
  INSERT INTO messages(group_id,user_id,body,created,fellowship_id)
    VALUES (NEW.group_id,NEW.user_id,'Prayer request'||char(10)||NEW.body,NEW.created,NEW.id);
END;
CREATE TRIGGER poll_chat_post AFTER INSERT ON group_polls BEGIN
  INSERT INTO messages(group_id,user_id,body,created,fellowship_id)
    VALUES (NEW.group_id,NEW.user_id,'Poll'||char(10)||NEW.question,NEW.created,NEW.id);
END;

CREATE TRIGGER prayer_chat_removal AFTER DELETE ON group_prayers
WHEN EXISTS (SELECT 1 FROM groups WHERE id=OLD.group_id) BEGIN
  UPDATE messages SET body='',deleted_at=unixepoch()*1000 WHERE fellowship_id=OLD.id AND deleted_at IS NULL;
END;
CREATE TRIGGER chat_fellowship_removal AFTER UPDATE OF deleted_at ON messages
WHEN NEW.fellowship_id IS NOT NULL AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM group_prayers WHERE id=NEW.fellowship_id;
  DELETE FROM group_polls WHERE id=NEW.fellowship_id;
END;

CREATE TRIGGER poll_vote_insert_revision AFTER INSERT ON group_poll_votes
WHEN EXISTS (SELECT 1 FROM messages m JOIN groups g ON g.id=m.group_id WHERE fellowship_id=NEW.poll_id AND deleted_at IS NULL) BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.poll_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.poll_id;
END;

CREATE TRIGGER poll_vote_update_revision AFTER UPDATE OF choice ON group_poll_votes
WHEN EXISTS (SELECT 1 FROM messages m JOIN groups g ON g.id=m.group_id WHERE fellowship_id=NEW.poll_id AND deleted_at IS NULL) BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=NEW.poll_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=NEW.poll_id;
END;

CREATE TRIGGER poll_vote_delete_revision AFTER DELETE ON group_poll_votes
WHEN EXISTS (SELECT 1 FROM messages m JOIN groups g ON g.id=m.group_id WHERE fellowship_id=OLD.poll_id AND deleted_at IS NULL) BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE fellowship_id=OLD.poll_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id)
    WHERE fellowship_id=OLD.poll_id;
END;
