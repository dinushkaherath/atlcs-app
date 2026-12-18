CREATE TABLE direct_message_pins (
  conversation_id TEXT NOT NULL REFERENCES direct_conversations(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
  pinned_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id,message_id)
);
CREATE INDEX direct_pins_message ON direct_message_pins(message_id);
CREATE INDEX direct_pins_order ON direct_message_pins(conversation_id,pinned_at DESC,message_id DESC);

CREATE TABLE group_message_pins (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  pinned_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id,message_id)
);
CREATE INDEX group_pins_message ON group_message_pins(message_id);
CREATE INDEX group_pins_order ON group_message_pins(group_id,pinned_at DESC,message_id DESC);
INSERT INTO group_message_pins(group_id,message_id)
SELECT p.group_id,p.message_id FROM group_pins p
JOIN messages m ON m.id=p.message_id AND m.group_id=p.group_id;

CREATE TABLE group_chat_revisions (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL
);
ALTER TABLE messages ADD COLUMN edited_at INTEGER;
ALTER TABLE messages ADD COLUMN deleted_at INTEGER;
ALTER TABLE messages ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN attachment_key TEXT;
ALTER TABLE messages ADD COLUMN attachment_mime TEXT;
ALTER TABLE messages ADD COLUMN attachment_size INTEGER;
ALTER TABLE messages ADD COLUMN attachment_duration INTEGER;
ALTER TABLE messages ADD COLUMN client_token TEXT;
CREATE INDEX group_message_attachment ON messages(attachment_key) WHERE attachment_key IS NOT NULL;
CREATE UNIQUE INDEX group_message_token ON messages(user_id,client_token);
CREATE INDEX group_message_revision ON messages(group_id,revision) WHERE revision>0;

-- Keep writes by the previous Worker compatible between the migration and deployment.
CREATE TRIGGER legacy_group_pin_added AFTER INSERT ON group_pins BEGIN
  INSERT OR IGNORE INTO group_message_pins(group_id,message_id,pinned_at)
    SELECT NEW.group_id,NEW.message_id,unixepoch()*1000 FROM messages
    WHERE id=NEW.message_id AND group_id=NEW.group_id AND deleted_at IS NULL;
END;
CREATE TRIGGER legacy_group_pin_replaced AFTER UPDATE OF message_id ON group_pins
WHEN OLD.message_id<>NEW.message_id BEGIN
  DELETE FROM group_message_pins WHERE group_id=OLD.group_id AND message_id=OLD.message_id;
  INSERT OR IGNORE INTO group_message_pins(group_id,message_id,pinned_at)
    SELECT NEW.group_id,NEW.message_id,unixepoch()*1000 FROM messages
    WHERE id=NEW.message_id AND group_id=NEW.group_id AND deleted_at IS NULL;
END;
CREATE TRIGGER legacy_group_pin_removed AFTER DELETE ON group_pins BEGIN
  DELETE FROM group_message_pins WHERE group_id=OLD.group_id AND message_id=OLD.message_id;
END;

CREATE TABLE group_message_uploads (
  attachment_key TEXT PRIMARY KEY,
  purge_after INTEGER NOT NULL
);
CREATE INDEX group_message_upload_expiry ON group_message_uploads(purge_after,attachment_key);
CREATE TRIGGER group_message_upload_commit AFTER INSERT ON messages
WHEN NEW.attachment_key IS NOT NULL BEGIN
  DELETE FROM group_message_uploads WHERE attachment_key=NEW.attachment_key;
END;
CREATE TRIGGER group_message_upload_cleanup AFTER DELETE ON group_message_uploads
WHEN NOT EXISTS (SELECT 1 FROM messages WHERE attachment_key=OLD.attachment_key) BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.attachment_key);
END;
CREATE TRIGGER group_message_attachment_cleanup AFTER DELETE ON messages
WHEN OLD.attachment_key IS NOT NULL BEGIN
  INSERT OR IGNORE INTO pending_media_deletions(id) VALUES (OLD.attachment_key);
END;

CREATE TABLE group_message_reactions (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES accounts(user_id) ON DELETE CASCADE,
  reaction TEXT NOT NULL CHECK (reaction IN ('heart','up','down','laugh','emphasis','question')),
  PRIMARY KEY (message_id,user_id)
);
CREATE INDEX group_message_reactions_user ON group_message_reactions(user_id);

CREATE TRIGGER group_message_soft_delete AFTER UPDATE OF deleted_at ON messages
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM group_message_reactions WHERE message_id=NEW.id;
  DELETE FROM group_pins WHERE message_id=NEW.id;
  DELETE FROM group_message_pins WHERE message_id=NEW.id;
  INSERT OR IGNORE INTO pending_media_deletions(id)
    SELECT OLD.attachment_key WHERE OLD.attachment_key IS NOT NULL;
END;
CREATE TRIGGER direct_message_pin_cleanup AFTER UPDATE OF deleted_at ON direct_messages
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
  DELETE FROM direct_message_pins WHERE message_id=NEW.id;
END;

CREATE TRIGGER group_message_edit_revision AFTER UPDATE OF body,deleted_at ON messages
WHEN OLD.body IS NOT NEW.body OR OLD.deleted_at IS NOT NEW.deleted_at BEGIN
  INSERT INTO group_chat_revisions(group_id,revision) VALUES (NEW.group_id,1)
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=NEW.group_id) WHERE id=NEW.id;
END;
CREATE TRIGGER group_reaction_added AFTER INSERT ON group_message_reactions BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE id=NEW.message_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id) WHERE id=NEW.message_id;
END;
CREATE TRIGGER group_reaction_changed AFTER UPDATE OF reaction ON group_message_reactions WHEN OLD.reaction<>NEW.reaction BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE id=NEW.message_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id) WHERE id=NEW.message_id;
END;
CREATE TRIGGER group_reaction_removed AFTER DELETE ON group_message_reactions BEGIN
  INSERT INTO group_chat_revisions(group_id,revision)
    SELECT group_id,1 FROM messages WHERE id=OLD.message_id
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id) WHERE id=OLD.message_id;
END;
