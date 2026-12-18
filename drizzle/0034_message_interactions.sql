ALTER TABLE direct_messages ADD COLUMN reply_to INTEGER REFERENCES direct_messages(id) ON DELETE SET NULL;
ALTER TABLE direct_messages ADD COLUMN edited_at INTEGER;
ALTER TABLE direct_messages ADD COLUMN deleted_at INTEGER;
ALTER TABLE direct_messages ADD COLUMN client_token TEXT;
ALTER TABLE direct_messages ADD COLUMN attachment_duration INTEGER;
ALTER TABLE direct_conversations ADD COLUMN message_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE direct_messages ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX direct_messages_reply ON direct_messages(reply_to) WHERE reply_to IS NOT NULL;
CREATE INDEX direct_messages_attachment ON direct_messages(attachment_key) WHERE attachment_key IS NOT NULL;
CREATE UNIQUE INDEX direct_messages_client_token ON direct_messages(sender_id, client_token);
CREATE INDEX direct_messages_revision ON direct_messages(conversation_id, revision) WHERE revision>0;
DROP INDEX direct_messages_unread;
CREATE INDEX direct_messages_unread ON direct_messages(conversation_id,id,sender_id,deleted_at) WHERE read_at IS NULL;
CREATE INDEX notification_inbox_unread ON notification_inbox(user_id, path) WHERE read_at IS NULL;

CREATE TABLE direct_message_uploads (attachment_key TEXT PRIMARY KEY, purge_after INTEGER NOT NULL);
CREATE INDEX direct_message_upload_expiry ON direct_message_uploads(purge_after, attachment_key);
CREATE TRIGGER direct_message_upload_commit AFTER INSERT ON direct_messages
WHEN NEW.attachment_key IS NOT NULL BEGIN
  DELETE FROM direct_message_uploads WHERE attachment_key=NEW.attachment_key;
END;

CREATE TRIGGER direct_message_upload_cleanup AFTER DELETE ON direct_message_uploads
WHEN NOT EXISTS (SELECT 1 FROM direct_messages WHERE attachment_key=OLD.attachment_key) BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.attachment_key);
END;

CREATE TABLE direct_message_reactions (
  message_id INTEGER NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  reaction TEXT NOT NULL CHECK (reaction IN ('heart', 'up', 'down', 'laugh', 'emphasis', 'question')),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX direct_message_reactions_user ON direct_message_reactions(user_id);

CREATE TRIGGER direct_message_soft_delete AFTER UPDATE OF deleted_at ON direct_messages
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM direct_message_reactions WHERE message_id=NEW.id;
  INSERT OR IGNORE INTO pending_media_deletions(id)
    SELECT OLD.attachment_key WHERE OLD.attachment_key IS NOT NULL;
END;

CREATE TRIGGER direct_message_revision AFTER UPDATE OF body, deleted_at ON direct_messages
WHEN OLD.body IS NOT NEW.body OR OLD.deleted_at IS NOT NEW.deleted_at BEGIN
  UPDATE direct_conversations SET message_revision=message_revision+1 WHERE id=NEW.conversation_id;
  UPDATE direct_messages SET revision=(SELECT message_revision FROM direct_conversations WHERE id=NEW.conversation_id) WHERE id=NEW.id;
END;

CREATE TRIGGER direct_reaction_added AFTER INSERT ON direct_message_reactions BEGIN
  UPDATE direct_conversations SET message_revision=message_revision+1 WHERE id=(SELECT conversation_id FROM direct_messages WHERE id=NEW.message_id);
  UPDATE direct_messages SET revision=(SELECT message_revision FROM direct_conversations WHERE id=direct_messages.conversation_id) WHERE id=NEW.message_id;
END;

CREATE TRIGGER direct_reaction_changed AFTER UPDATE OF reaction ON direct_message_reactions WHEN OLD.reaction<>NEW.reaction BEGIN
  UPDATE direct_conversations SET message_revision=message_revision+1 WHERE id=(SELECT conversation_id FROM direct_messages WHERE id=NEW.message_id);
  UPDATE direct_messages SET revision=(SELECT message_revision FROM direct_conversations WHERE id=direct_messages.conversation_id) WHERE id=NEW.message_id;
END;

CREATE TRIGGER direct_reaction_removed AFTER DELETE ON direct_message_reactions BEGIN
  UPDATE direct_conversations SET message_revision=message_revision+1 WHERE id=(SELECT conversation_id FROM direct_messages WHERE id=OLD.message_id);
  UPDATE direct_messages SET revision=(SELECT message_revision FROM direct_conversations WHERE id=direct_messages.conversation_id) WHERE id=OLD.message_id;
END;
