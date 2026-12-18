ALTER TABLE messages ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';
ALTER TABLE direct_messages ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';
ALTER TABLE group_message_reactions ADD COLUMN emoji TEXT;
ALTER TABLE direct_message_reactions ADD COLUMN emoji TEXT;

DROP TRIGGER direct_reaction_changed;
CREATE TRIGGER direct_reaction_changed AFTER UPDATE OF reaction,emoji ON direct_message_reactions
WHEN OLD.reaction IS NOT NEW.reaction OR OLD.emoji IS NOT NEW.emoji BEGIN
  UPDATE direct_conversations SET message_revision=message_revision+1 WHERE id=(SELECT conversation_id FROM direct_messages WHERE id=NEW.message_id);
  UPDATE direct_messages SET revision=(SELECT message_revision FROM direct_conversations WHERE id=direct_messages.conversation_id) WHERE id=NEW.message_id;
END;

DROP TRIGGER group_reaction_changed;
CREATE TRIGGER group_reaction_changed AFTER UPDATE OF reaction,emoji ON group_message_reactions
WHEN OLD.reaction IS NOT NEW.reaction OR OLD.emoji IS NOT NEW.emoji BEGIN
  INSERT INTO group_chat_revisions(group_id,revision) VALUES ((SELECT group_id FROM messages WHERE id=NEW.message_id),1)
    ON CONFLICT(group_id) DO UPDATE SET revision=revision+1;
  UPDATE messages SET revision=(SELECT revision FROM group_chat_revisions WHERE group_id=messages.group_id) WHERE id=NEW.message_id;
END;
